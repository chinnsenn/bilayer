import { test } from "vitest";
import assert from "node:assert/strict";
import {
  sender,
  settingsSender,
  settingsSenderNoTab,
  noticeText,
  BILIBILI_CONTEXT_P1,
  BILIBILI_CONTEXT_P2,
  bilibiliPageUrl,
  createWorker,
  readinessRequest,
  plain,
  connectionProbeFetcher,
} from "./helpers/translationWorkerHarness.mjs";

test("the toolbar icon opens one settings popup window and only focuses it on later clicks", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });

  await worker.triggerAction();
  assert.deepEqual(plain(worker.windowCalls.getAll), [{ populate: true }]);
  assert.deepEqual(
    plain(worker.windowCalls.create).map(({ url, type }) => ({ url, type })),
    [{ url: worker.settingsUrl, type: "popup" }],
  );
  assert.equal(worker.windowCalls.update.length, 0);
  assert.equal(worker.tabCalls.create.length, 0);

  // 设置窗口已经开着：再次点击不再叠窗，只聚焦既有窗口（url 可见时不需要动记录的 id）
  await worker.triggerAction();
  assert.equal(worker.openWindows.length, 1);
  assert.equal(worker.windowCalls.create.length, 1);
  assert.deepEqual(plain(worker.windowCalls.update), [
    { windowId: plain(worker.openWindows[0]).id, updateInfo: { focused: true } },
  ]);
  assert.equal(worker.windowCalls.get.length, 0);
  assert.equal(worker.tabCalls.create.length, 0);
});

test("reusing an open settings tab activates it when the caller sits in the same window", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  // 设置页与视频开在同一窗口：只聚焦窗口在界面上毫无变化，必须把设置页标签切到前台。
  const youtubeUrl = "https://www.youtube.com/watch?v=abcdefghijk";
  worker.openWindows.push({
    id: 501,
    tabs: [
      { id: 41, url: youtubeUrl },
      { id: 42, url: worker.settingsUrl },
    ],
  });

  assert.deepEqual(
    plain(
      await worker(
        { type: "BILAYER_OPEN_SETTINGS" },
        { id: "extension-id", frameId: 0, url: youtubeUrl, tab: { id: 41, url: youtubeUrl } },
      ),
    ),
    { ok: true, reused: true },
  );
  assert.equal(worker.windowCalls.create.length, 0, "an open settings tab is never duplicated");
  assert.equal(worker.tabCalls.create.length, 0);
  assert.deepEqual(plain(worker.tabCalls.update), [{ tabId: 42, updateProperties: { active: true } }]);
  assert.deepEqual(plain(worker.windowCalls.update), [{ windowId: 501, updateInfo: { focused: true } }]);
});

test("reusing a remembered settings window activates the settings tab it selects", async () => {
  const store = {};
  const session = {};
  const platform = { hideTabUrls: true, session, settingsTabRespond: true };
  const worker = createWorker(connectionProbeFetcher, {}, true, store, {}, platform);
  await worker.triggerAction();
  worker.tabCalls.update.length = 0;
  worker.windowCalls.update.length = 0;

  // url 不可见时只能靠记住的窗口 id 复用：定向切组成功后必须把该标签激活，否则点击没有可见结果。
  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "ai" }, settingsSenderNoTab)), {
    ok: true,
    reused: true,
  });
  assert.equal(worker.windowCalls.create.length, 1, "the remembered window is reused instead of stacking a new one");
  assert.deepEqual(plain(worker.tabCalls.sendMessage.at(-1)), {
    tabId: 10,
    request: { type: "BILAYER_SELECT_SETTINGS_TAB", tab: "ai" },
  });
  assert.deepEqual(plain(worker.tabCalls.update), [{ tabId: 10, updateProperties: { active: true } }]);
  assert.deepEqual(plain(worker.windowCalls.update), [
    { windowId: session.__settings_window_id__, updateInfo: { focused: true } },
  ]);
});

test("a rejected tab activation opens a new settings page instead of swallowing the click", async () => {
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { tabUpdateFails: true },
  );
  await worker.triggerAction();
  worker.windowCalls.create.length = 0;

  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS" }, settingsSenderNoTab)), {
    ok: true,
    reused: false,
  });
  assert.ok(worker.tabCalls.update.length >= 1, "the reuse attempt really tried to activate the settings tab");
  assert.deepEqual(plain(worker.tabCalls.update[0]), { tabId: 10, updateProperties: { active: true } });
  assert.equal(worker.windowCalls.create.length, 1, "the failed activation falls back to a new window");
  assert.equal(worker.tabCalls.create.length, 0);

  // 连开窗能力都没有的引擎：激活失败同样继续落到 tabs.create，而不是当作复用成功
  const noWindowsCreate = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { tabUpdateFails: true, omitWindowsCreate: true },
  );
  await noWindowsCreate.triggerAction();
  noWindowsCreate.tabCalls.create.length = 0;
  assert.deepEqual(plain(await noWindowsCreate({ type: "BILAYER_OPEN_SETTINGS" }, settingsSenderNoTab)), {
    ok: true,
    reused: false,
  });
  assert.deepEqual(
    plain(noWindowsCreate.tabCalls.create).map(({ url }) => url),
    [noWindowsCreate.settingsUrl],
  );
});

test("a settings window is reused by its remembered id when the engine hides tab urls", async () => {
  const store = {};
  const session = {};
  const openWindows = [];
  const platform = { hideTabUrls: true, session, openWindows };
  const worker = createWorker(connectionProbeFetcher, {}, true, store, {}, platform);

  await worker.triggerAction();
  assert.deepEqual(
    plain(worker.windowCalls.create).map(({ url, type }) => ({ url, type })),
    [{ url: worker.settingsUrl, type: "popup" }],
  );
  // 开窗 id 记在会话存储里，供 url 不可见的引擎在下次点击时复核
  assert.equal(session.__settings_window_id__, plain(worker.openWindows[0]).id);
  assert.equal(store.__settings_window_id__, undefined);

  // 同一 worker 再点：getAll 看不到 url，靠记录的 id 校验并聚焦既有窗口，不叠第二个窗口。
  // 没有定向切组、url 也不可见时无从证明哪个标签是设置页，绝不猜标签去激活（同一窗口里的视频页 url 同样不可见）。
  await worker.triggerAction();
  assert.equal(worker.windowCalls.create.length, 1);
  assert.deepEqual(plain(worker.windowCalls.get), [session.__settings_window_id__]);
  assert.deepEqual(plain(worker.tabCalls.update), []);
  assert.deepEqual(plain(worker.windowCalls.update), [
    { windowId: session.__settings_window_id__, updateInfo: { focused: true } },
  ]);

  // 后台被回收后重启（同一份会话存储与同一批浏览器窗口）：仍然不叠窗
  const restarted = createWorker(connectionProbeFetcher, {}, true, store, {}, platform);
  assert.deepEqual(plain(await restarted({ type: "BILAYER_OPEN_SETTINGS" }, settingsSender)), { ok: true, reused: true });
  assert.equal(restarted.windowCalls.create.length, 0);
  assert.deepEqual(plain(restarted.tabCalls.update), []);
  assert.deepEqual(plain(restarted.windowCalls.update), [
    { windowId: session.__settings_window_id__, updateInfo: { focused: true } },
  ]);

  // 记录的窗口已经被用户关掉（windows.get 拒绝）：如实开一个新的，并更新记录
  const gone = createWorker(connectionProbeFetcher, {}, true, store, {}, { ...platform, windowGone: true });
  assert.deepEqual(plain(await gone({ type: "BILAYER_OPEN_SETTINGS" }, settingsSender)), { ok: true, reused: false });
  assert.equal(gone.windowCalls.create.length, 1);
  assert.equal(session.__settings_window_id__, plain(gone.openWindows[0]).id);
});

test("without session storage the window id is forgotten when the browser starts", async () => {
  const store = {};
  const platform = { hideTabUrls: true, omitStorageSession: true };
  const first = createWorker(connectionProbeFetcher, {}, true, store, {}, platform);

  await first.triggerAction();
  assert.equal(store.__settings_window_id__, plain(first.openWindows[0]).id);

  // 浏览器重启：窗口 id 会被新会话复用，启动事件必须把上个会话的记录作废
  const restarted = createWorker(connectionProbeFetcher, {}, true, store, {}, platform);
  restarted.triggerStartup();
  assert.equal(store.__settings_window_id__, null);

  await restarted.triggerAction();
  assert.equal(restarted.windowCalls.get.length, 0);
  assert.equal(restarted.windowCalls.create.length, 1);
});

test("a missing or rejecting windows API falls back to a settings tab", async () => {
  const noApi = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { omitWindowsCreate: true },
  );
  assert.equal("create" in noApi.windows, false);
  await noApi.triggerAction();
  assert.equal(noApi.windowCalls.create.length, 0);
  assert.deepEqual(
    plain(noApi.tabCalls.create).map(({ url }) => url),
    [noApi.settingsUrl],
  );

  const rejected = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { createFails: true },
  );
  await rejected.triggerAction();
  assert.equal(rejected.windowCalls.create.length, 1);
  assert.equal(rejected.windowCalls.update.length, 0);
  assert.deepEqual(
    plain(rejected.tabCalls.create).map(({ url }) => url),
    [rejected.settingsUrl],
  );

  // 连回落路径都不可用时如实报错，不静默装作开过窗口
  const doomed = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { createFails: true, tabsCreateFails: true },
  );
  assert.deepEqual(plain(await doomed({ type: "BILAYER_OPEN_SETTINGS" }, settingsSender)), {
    ok: false,
    errorCode: "unavailable",
  });
});

test("the settings page is authorized by URL whether or not the sender carries a tab", async () => {
  const worker = createWorker(connectionProbeFetcher);
  const probe = (from) => worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "openai" } }, from);

  // 独立窗口/标签页里的设置页文档：有 sender.tab 不再是拒绝理由（action popup 时代才要求无 tab）
  // 成功回包还带实测延迟，值随机器变化，故只钉住这里关心的授权结果与其余字段形状。
  const sent = plain(await probe(settingsSender));
  assert.deepEqual({ ...sent, latencyMs: 0, firstLineMs: 0 }, { ok: true, requestCount: 1, latencyMs: 0, firstLineMs: 0 });
  assert.equal(typeof sent.latencyMs, "number");
  // 旧 action popup 的无 tab 形状是同一 URL、同一身份，同样通过
  const sentNoTab = plain(await probe(settingsSenderNoTab));
  assert.deepEqual({ ...sentNoTab, latencyMs: 0, firstLineMs: 0 }, { ok: true, requestCount: 1, latencyMs: 0, firstLineMs: 0 });
  assert.equal(typeof sentNoTab.latencyMs, "number");

  // 就绪度查询对同一 sender 也放行，返回就绪信息而不是“未配置”的假象
  const readiness = plain(await worker(readinessRequest, settingsSender));
  assert.equal(typeof readiness.healthBootId, "string");
  assert.ok(readiness.healthBootId.length > 0);
  assert.equal(readiness.health?.status, "healthy");
  assert.equal(readiness.healthRevision, readiness.health.revision);
  const { health: _health, healthBootId: _bootId, healthRevision: _revision, ...readinessCore } = readiness;
  assert.deepEqual(readinessCore, {
    ok: true,
    configured: true,
    providerName: "OpenAI 官方",
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "openai", model: "gpt-4o-mini" },
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: null,
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });

  // 其它扩展页面、别的扩展 id 与网页仍被拒
  const denied = [
    {
      id: "extension-id",
      url: "extension://src/settings/other.html",
      tab: { id: 4, url: "extension://src/settings/other.html" },
    },
    { id: "other-extension", url: worker.settingsUrl, tab: { id: 5, url: worker.settingsUrl } },
    { id: "extension-id", url: "https://www.netflix.com/watch/42", tab: { url: "https://www.netflix.com/watch/42" } },
  ];
  for (const from of denied) {
    assert.equal((await probe(from)).errorCode, "configuration", JSON.stringify(from));
  }
});

test("BILAYER_OPEN_SETTINGS opens the settings window only for extension pages", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const onboarding = {
    id: "extension-id",
    url: "extension://onboarding.html",
    tab: { id: 1, url: "extension://onboarding.html" },
  };

  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS" }, onboarding)), { ok: true, reused: false });
  assert.deepEqual(
    plain(worker.windowCalls.create).map(({ url, type }) => ({ url, type })),
    [{ url: worker.settingsUrl, type: "popup" }],
  );

  // 设置页自己请求时命中已有窗口，只聚焦（与工具栏点击同一条实现）
  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS" }, settingsSenderNoTab)), { ok: true, reused: true });
  assert.equal(worker.windowCalls.create.length, 1);
  assert.deepEqual(plain(worker.windowCalls.update), [
    { windowId: plain(worker.openWindows[0]).id, updateInfo: { focused: true } },
  ]);

  // 其它扩展页面与观剧页内容脚本被拒，且不产生任何开窗/开标签调用
  for (const from of [
    {
      id: "extension-id",
      url: "extension://src/settings/other.html",
      tab: { id: 4, url: "extension://src/settings/other.html" },
    },
    sender,
  ]) {
    assert.deepEqual(
      plain(await worker({ type: "BILAYER_OPEN_SETTINGS" }, from)),
      { ok: false, errorCode: "configuration" },
      JSON.stringify(from),
    );
  }
  assert.equal(worker.tabCalls.create.length, 0);
});

test("a quick-menu request deep-links a new settings window to AI translation", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const onboarding = {
    id: "extension-id",
    url: "extension://onboarding.html",
    tab: { id: 1, url: "extension://onboarding.html" },
  };
  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "ai" }, onboarding)), { ok: true, reused: false });
  assert.deepEqual(
    plain(worker.windowCalls.create).map(({ url }) => url),
    [`${worker.settingsUrl}?tab=ai`],
  );
});

test("settings deep-link tab accepts five groups and rejects removed aliases", async () => {
  for (const tab of ["subtitles", "appearance", "ai", "data", "about"]) {
    const worker = createWorker(async () => {
      throw new Error("must not reach the network");
    });
    const onboarding = {
      id: "extension-id",
      url: "extension://onboarding.html",
      tab: { id: 1, url: "extension://onboarding.html" },
    };
    await worker({ type: "BILAYER_OPEN_SETTINGS", tab }, onboarding);
    assert.deepEqual(
      plain(worker.windowCalls.create).map(({ url }) => url),
      [`${worker.settingsUrl}?tab=${tab}`],
    );
  }
  for (const tab of [
    "services",
    "cache",
    "usage",
    "provider",
    "styles",
    "diagnostics",
    "../evil",
    "__proto__",
    "AI",
    "ai&x=1",
    "",
    7,
    null,
  ]) {
    const worker = createWorker(async () => {
      throw new Error("must not reach the network");
    });
    const onboarding = {
      id: "extension-id",
      url: "extension://onboarding.html",
      tab: { id: 1, url: "extension://onboarding.html" },
    };
    await worker({ type: "BILAYER_OPEN_SETTINGS", tab }, onboarding);
    assert.deepEqual(
      plain(worker.windowCalls.create).map(({ url }) => url),
      [worker.settingsUrl],
      String(tab),
    );
  }
});

test("an open settings page switches tabs in place and preserves its draft state", async () => {
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { settingsTabRespond: true },
  );
  await worker.triggerAction();
  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "ai" }, settingsSenderNoTab)), {
    ok: true,
    reused: true,
  });
  assert.equal(worker.windowCalls.create.length, 1);
  assert.equal(worker.tabCalls.create.length, 0);
  assert.deepEqual(plain(worker.tabCalls.sendMessage.at(-1)), {
    tabId: 10,
    request: { type: "BILAYER_SELECT_SETTINGS_TAB", tab: "ai" },
  });
  assert.deepEqual(plain(worker.tabCalls.update), [{ tabId: 10, updateProperties: { active: true } }]);
  assert.equal(worker.windowCalls.update.filter((call) => Object.hasOwn(call.updateInfo, "focused")).length, 1);
});

test("an AI deep link still messages an existing settings page whose URL already has tab=ai", async () => {
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { settingsTabRespond: true },
  );
  await worker.triggerAction();
  worker.openWindows[0].tabs[0].url = `${worker.settingsUrl}?tab=ai`;

  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "ai" }, settingsSenderNoTab)), {
    ok: true,
    reused: true,
  });
  assert.deepEqual(plain(worker.tabCalls.sendMessage.at(-1)), {
    tabId: 10,
    request: { type: "BILAYER_SELECT_SETTINGS_TAB", tab: "ai" },
  });
  assert.equal(worker.tabCalls.create.length, 0);
});

test("a nonresponsive settings tab fallback opens the AI page without refocusing the stale window", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  await worker.triggerAction();
  worker.openWindows[0].tabs[0].url = `${worker.settingsUrl}?tab=ai`;

  assert.deepEqual(plain(await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "ai" }, settingsSenderNoTab)), {
    ok: true,
    reused: false,
  });
  assert.deepEqual(plain(worker.tabCalls.create), [{ url: `${worker.settingsUrl}?tab=ai` }]);
  assert.equal(worker.windowCalls.update.length, 0, "the fallback must not refocus the stale settings window");
});

test("player opens bind settings to the verified source tab without retaining its URL", async () => {
  const session = {};
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { session },
  );
  const youtubeUrl = "https://www.youtube.com/watch?v=abcdefghijk&signature=not-stored";
  const youtubeSender = { id: "extension-id", frameId: 0, url: youtubeUrl, tab: { id: 610, url: youtubeUrl } };
  assert.deepEqual(
    plain(
      await worker({ type: "BILAYER_OPEN_SETTINGS", tabId: 999, url: "https://bilibili.com/video/BV1TEST00001" }, youtubeSender),
    ),
    { ok: true, reused: false },
  );
  assert.deepEqual(plain(session.__settings_source_hint__), {
    tabId: 610,
    siteId: "youtube",
    contextKey: "youtube:abcdefghijk",
  });
  assert.equal(JSON.stringify(session.__settings_source_hint__).includes("signature"), false);
  assert.equal(JSON.stringify(session.__settings_source_hint__).includes("999"), false);
  assert.deepEqual(plain(await worker.asSettings({ type: "BILAYER_GET_SETTINGS_SOURCE" })), {
    ok: true,
    source: { tabId: 610, siteId: "youtube", contextKey: "youtube:abcdefghijk" },
  });

  const bilibiliUrl = bilibiliPageUrl(2);
  assert.deepEqual(
    plain(
      await worker(
        { type: "BILAYER_OPEN_SETTINGS" },
        {
          id: "extension-id",
          frameId: 0,
          url: bilibiliUrl,
          tab: { id: 611, url: bilibiliUrl },
        },
      ),
    ),
    { ok: true, reused: true },
  );
  assert.deepEqual(
    plain(session.__settings_source_hint__),
    {
      tabId: 611,
      siteId: "bilibili",
      contextKey: BILIBILI_CONTEXT_P2,
    },
    "an unverified Bilibili CID remains a valid settings source but is not asserted as mediaId",
  );

  await worker.triggerAction({ id: 612, url: "https://www.netflix.com/watch/episode-a" });
  assert.deepEqual(plain(session.__settings_source_hint__), {
    tabId: 612,
    siteId: "netflix",
    contextKey: "netflix:episode-a",
  });
  await worker.triggerAction({ id: 613, url: bilibiliPageUrl(1) });
  assert.deepEqual(
    plain(session.__settings_source_hint__),
    {
      tabId: 613,
      siteId: "bilibili",
      contextKey: BILIBILI_CONTEXT_P1,
    },
    "a toolbar click replaces the previous player-button source",
  );
  worker.setTabUrl(613, "https://www.bilibili.com/video/BV1TEST00001?p=3");
  assert.deepEqual(plain(await worker.asSettings({ type: "BILAYER_GET_SETTINGS_SOURCE" })), { ok: true, source: null });
  assert.equal(session.__settings_source_hint__, null, "closed or route-replaced sources are cleared on a fresh read");

  // 工具栏改用 popup 之后，popup 打开设置不携带任何播放来源：旧 hint 被清空而不是沿用。
  const navigatedSession = { __settings_source_hint__: { tabId: 614, siteId: "youtube", contextKey: "youtube:abcdefghijk" } };
  const navigatedWorker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    {
      session: navigatedSession,
      getTab(tabId, liveTabUrls) {
        return { id: tabId, url: liveTabUrls.get(tabId) ?? "" };
      },
    },
  );
  await navigatedWorker.triggerAction();
  assert.equal(
    navigatedSession.__settings_source_hint__,
    null,
    "the toolbar popup opens settings without reusing a stale playback source",
  );
});

test("only current supported content senders may open settings from a player", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const denied = [
    {
      id: "other-extension",
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      tab: { id: 620, url: "https://www.youtube.com/watch?v=abcdefghijk" },
    },
    {
      id: "extension-id",
      frameId: 2,
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      tab: { id: 621, url: "https://www.youtube.com/watch?v=abcdefghijk" },
    },
    { id: "extension-id", url: "https://www.netflix.com/browse", tab: { id: 622, url: "https://www.netflix.com/browse" } },
    { id: "extension-id", url: "https://example.com/watch/42", tab: { id: 623, url: "https://example.com/watch/42" } },
    {
      id: "extension-id",
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      tab: { url: "https://www.youtube.com/watch?v=abcdefghijk" },
    },
  ];
  for (const sender of denied) {
    assert.deepEqual(
      plain(
        await worker({ type: "BILAYER_OPEN_SETTINGS", tabId: 999, url: "https://www.bilibili.com/video/BV1TEST00001" }, sender),
      ),
      { ok: false, errorCode: "configuration" },
      JSON.stringify(sender),
    );
  }
  assert.equal(worker.windowCalls.create.length, 0);
  assert.deepEqual(plain(await worker({ type: "BILAYER_GET_SETTINGS_SOURCE" }, sender)), {
    ok: false,
    errorCode: "configuration",
  });
});

test("late opens and stale source verification cannot overwrite or clear a newer player source", async () => {
  let delayedTabId = null;
  let delayedRead = null;
  const platform = {
    getTab(tabId, liveTabUrls) {
      if (tabId === delayedTabId && delayedRead) {
        delayedRead.markStarted();
        return delayedRead.promise;
      }
      return { id: tabId, url: liveTabUrls.get(tabId) ?? "" };
    },
  };
  const session = {};
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {},
    { session, ...platform },
  );
  const tabAUrl = "https://www.youtube.com/watch?v=abcdefghijk";
  const tabBUrl = bilibiliPageUrl(1);
  const makeDelayedRead = () => {
    let resolve;
    let markStarted;
    const started = new Promise((done) => {
      markStarted = done;
    });
    const promise = new Promise((done) => {
      resolve = done;
    });
    return { started, promise, resolve, markStarted };
  };
  const oldCapture = makeDelayedRead();
  delayedTabId = 630;
  delayedRead = oldCapture;
  const oldOpen = worker(
    { type: "BILAYER_OPEN_SETTINGS" },
    {
      id: "extension-id",
      frameId: 0,
      url: tabAUrl,
      tab: { id: 630, url: tabAUrl },
    },
  );
  await oldCapture.started;
  delayedTabId = null;
  const newOpen = worker(
    { type: "BILAYER_OPEN_SETTINGS" },
    {
      id: "extension-id",
      frameId: 0,
      url: tabBUrl,
      tab: { id: 631, url: tabBUrl },
    },
  );
  assert.deepEqual(plain(await newOpen), { ok: true, reused: false });
  oldCapture.resolve({ id: 630, url: tabAUrl });
  assert.deepEqual(plain(await oldOpen), { ok: false, errorCode: "context_changed" });
  assert.deepEqual(plain(session.__settings_source_hint__), {
    tabId: 631,
    siteId: "bilibili",
    contextKey: BILIBILI_CONTEXT_P1,
  });

  const staleVerification = makeDelayedRead();
  delayedTabId = 631;
  delayedRead = staleVerification;
  const sourceRead = worker.asSettings({ type: "BILAYER_GET_SETTINGS_SOURCE" });
  await staleVerification.started;
  const tabCUrl = "https://www.netflix.com/watch/episode-c";
  const newerOpen = worker(
    { type: "BILAYER_OPEN_SETTINGS" },
    {
      id: "extension-id",
      frameId: 0,
      url: tabCUrl,
      tab: { id: 632, url: tabCUrl },
    },
  );
  assert.deepEqual(plain(await newerOpen), { ok: true, reused: true });
  staleVerification.resolve({ id: 631, url: "https://example.com/" });
  assert.deepEqual(plain(await sourceRead), {
    ok: true,
    source: { tabId: 632, siteId: "netflix", contextKey: "netflix:episode-c" },
  });
  assert.deepEqual(plain(session.__settings_source_hint__), {
    tabId: 632,
    siteId: "netflix",
    contextKey: "netflix:episode-c",
  });
});

test("settings tab proxy routes state/reload/cache/query/onboarding through background and rejects non-settings senders", async () => {
  const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const worker = createWorker(
    async () => { throw new Error("must not reach the network"); },
    {},
    true,
    {},
    {},
    {
      tabWindowId: 88,
      tabTitle: "Sample title - YouTube",
      onTabMessage(tabId, request) {
        if (tabId !== 77) return null;
        if (request.type === "BILAYER_GET_STATE") return { siteId: "youtube", mediaId: "youtube:dQw4w9WgXcQ" };
        if (request.type === "BILAYER_RELOAD") return { ok: true };
        if (request.type === "BILAYER_CACHE_ACTION") return { ok: true, action: request.action, mediaId: request.mediaId };
        return null;
      },
    },
  );
  worker.setTabUrl(77, ytUrl);
  const contentSender = { id: "extension-id", frameId: 0, url: ytUrl, tab: { id: 77, url: ytUrl } };

  // 非设置页 sender 一律拒绝，且不触发 tabs.* 调用
  for (const type of [
    "BILAYER_SETTINGS_GET_TAB_STATE",
    "BILAYER_SETTINGS_RELOAD_TAB",
    "BILAYER_SETTINGS_CACHE_ACTION",
    "BILAYER_SETTINGS_QUERY_ACTIVE_TABS",
    "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB",
    "BILAYER_OPEN_ONBOARDING",
  ]) {
    assert.deepEqual(
      plain(await worker({ type, tabId: 77, action: "retranslate" }, contentSender)),
      { ok: false, errorCode: "configuration" },
    );
  }
  assert.equal(worker.tabCalls.sendMessage.length, 0);
  assert.equal(worker.tabCalls.create.length, 0);

  // 设置页（含嵌入抽屉 iframe 的非顶层 frame）可经后台代理访问
  const drawerSettingsSender = {
    id: "extension-id",
    frameId: 12,
    url: "extension://settings.html?drawer=1",
    tab: { id: 77, url: ytUrl },
  };
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 77 }, drawerSettingsSender)),
    { ok: true, state: { siteId: "youtube", mediaId: "youtube:dQw4w9WgXcQ" } },
  );
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_RELOAD_TAB", tabId: 77 }, drawerSettingsSender)),
    { ok: true, result: { ok: true } },
  );
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_CACHE_ACTION", tabId: 77, action: "retranslate", mediaId: "youtube:dQw4w9WgXcQ" }, drawerSettingsSender)),
    { ok: true, result: { ok: true, action: "retranslate", mediaId: "youtube:dQw4w9WgXcQ" } },
  );
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS" }, drawerSettingsSender)),
    { ok: true, tabs: [{ id: 77, url: ytUrl, title: "Sample title - YouTube" }] },
  );
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 77 }, drawerSettingsSender)),
    { ok: true },
  );
  assert.deepEqual(plain(worker.tabCalls.update), [{ tabId: 77, updateProperties: { active: true } }]);
  assert.deepEqual(plain(worker.windowCalls.update), [{ windowId: 88, updateInfo: { focused: true } }]);
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_OPEN_ONBOARDING" }, drawerSettingsSender)),
    { ok: true },
  );
  assert.deepEqual(plain(worker.tabCalls.create), [{ url: "extension://onboarding.html" }]);

  // 非法 tabId 或未知缓存动作返回 configuration，不投递给 tab
  const beforeSendCount = worker.tabCalls.sendMessage.length;
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: -1 }, drawerSettingsSender)),
    { ok: false, errorCode: "configuration" },
  );
  assert.deepEqual(
    plain(await worker({ type: "BILAYER_SETTINGS_CACHE_ACTION", tabId: 77, action: "drop-table" }, drawerSettingsSender)),
    { ok: false, errorCode: "configuration" },
  );
  assert.equal(worker.tabCalls.sendMessage.length, beforeSendCount);
});

test("live preview is forwarded only for exact settings senders that opt in", async () => {
  const tabId = 77;
  const request = { type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId };
  const publicState = { siteId: "youtube", mediaId: "youtube:dQw4w9WgXcQ" };
  const liveTranslationPreview = [{
    key: "cue-1", timeMs: 500, sourceText: "live source", translatedText: "live translation", status: "ready",
  }];
  const worker = createWorker(async () => assert.fail("unexpected network request"), {}, true, {}, {}, {
    onTabMessage(id, message) {
      assert.equal(id, tabId);
      assert.equal(message.type, "BILAYER_GET_STATE");
      // Even an unexpected preview in an ordinary reply must be stripped by the proxy.
      return { ...publicState, liveTranslationPreview };
    },
  });

  for (const from of [
    { id: "extension-id", url: "extension://popup.html" },
    { id: "extension-id", url: "extension://settings.html.evil" },
    { id: "other-extension", url: "extension://settings.html" },
    { id: "extension-id", tab: { id: tabId, url: "extension://settings.html" } },
  ]) {
    assert.deepEqual(plain(await worker({ ...request, includeLivePreview: true }, from)), {
      ok: false, errorCode: "configuration",
    });
  }
  assert.equal(worker.dispatch(
    { type: "BILAYER_GET_STATE", tabId, includeLivePreview: true },
    { id: "extension-id", url: "extension://popup.html" },
    () => assert.fail("background must not answer content playback messages"),
  ), false);
  assert.deepEqual(plain(worker.tabCalls.sendMessage), []);

  const settings = { id: "extension-id", url: "extension://settings.html?drawer=1#usage", frameId: 12 };
  assert.deepEqual(plain(await worker(request, settings)), { ok: true, state: publicState });
  assert.deepEqual(plain(await worker({ ...request, includeLivePreview: "true" }, settings)), { ok: true, state: publicState });
  assert.deepEqual(plain(await worker({ ...request, includeLivePreview: true }, settings)), {
    ok: true, state: { ...publicState, liveTranslationPreview },
  });
  assert.deepEqual(plain(worker.tabCalls.sendMessage), [
    { tabId, request: { type: "BILAYER_GET_STATE" } },
    { tabId, request: { type: "BILAYER_GET_STATE" } },
    { tabId, request: { type: "BILAYER_GET_STATE", includeLivePreview: true } },
  ]);
});
