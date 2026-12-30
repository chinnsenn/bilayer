// [INPUT]: 隔离工具栏、网站注册表与翻译文案。
// [OUTPUT]: 验证当前标签与嵌入播放器状态、权限和设置导航。
// [POS]: 工具栏与浏览器消息边界的组件回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { mountPopup } from "./popupHarness";
import { describe, test, expect } from "vitest";
import zhLocale from "../../../extension/locales/zh_CN.json";
import { siteForUrl } from "../../../extension/src/siteRegistry";
const youtubeState = (second: unknown, playbackDiagnostics?: unknown) => ({
  url: "https://www.youtube.com/watch?v=arj7oStGLkU",
  siteId: "youtube",
  contextKey: siteForUrl("https://www.youtube.com/watch?v=arj7oStGLkU")!.contextKey,
  mediaId: "youtube:arj7oStGLkU",
  subtitleAvailability: "available",
  resolved: { first: { status: "ready" }, second },
  ...(playbackDiagnostics ? { playbackDiagnostics } : {}),
});

test.each([
  [{ status: "ready" }, "ready", "success", "popupStatusReady"],
  [{ status: "waiting" }, "ready", "pending", "popupStatusWaitingAi"],
  [{ status: "off" }, "firstOnly", "neutral", "popupStatusFirstOnly"],
  [{ status: "unavailable" }, "secondUnavailable", "neutral", "popupStatusSecondUnavailable"],
] as const)("第二字幕 %o 时状态报 %s、指示器 %s、文案取 %s", async (second, status, tone, key) => {
  const popup = await mountPopup(true, true, youtubeState(second));
  try {
    expect(popup.indicator()).toEqual({ tone, status, symbol: expect.any(String) });
    expect(popup.statusText()).toBe(key);
  } finally {
    popup.dispose();
  }
});

test("pending playback and stale replies cannot replace the latest popup status", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    holdFirstState: true,
    refreshedState: youtubeState({ status: "unavailable" }),
  });
  try {
    expect(popup.statusText()).toBe("commonLoading");
    popup.refresh();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusSecondUnavailable");
    popup.completeFirstState();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusSecondUnavailable");
  } finally {
    popup.dispose();
  }
});

test("the popup rereads a changed watch route before displaying its held reply", async () => {
  const nextUrl = "https://www.youtube.com/watch?v=abcdefghijk";
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    holdFirstState: true,
    refreshedState: { ...youtubeState({ status: "off" }), url: nextUrl,
      contextKey: "youtube:abcdefghijk", mediaId: "youtube:abcdefghijk" },
  });
  try {
    expect(popup.statusText()).toBe("commonLoading");
    expect(popup.switches().map(node => node.props["aria-checked"])).toEqual([true, true]);
    popup.setTabUrl(nextUrl);
    popup.completeFirstState();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusFirstOnly");
  } finally { popup.dispose(); }
});

test("unsupported page keeps its status row, omits the site switch, and reflects master-off", async () => {
  const popup = await mountPopup(true, true, null, { tabUrl: "https://example.com/" });
  try {
    expect(popup.switches()).toHaveLength(1);
    expect(popup.rows()).toHaveLength(4);
    expect(popup.statusText()).toBe("popupStatusUnsupported");
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusDisabled");
  } finally {
    popup.dispose();
  }
});

test("popup uses the shared playback title and opens the Translation status group", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }, {
    source: "site", cue: { id: "4", status: "ready" }, inFlight: 0, failure: null, retryAt: null,
  }));
  try {
    expect(popup.statusText()).toBe("playbackStatusSiteTitle");
    const statusLink = popup.buttons().find((node) => String(node.props.class ?? "").includes("popup-status-link"));
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "translationStatus", "settings"]);
    expect(statusLink).toBeDefined();
    popup.click(statusLink!);
    await popup.flush();
    expect(popup.messages).toContainEqual(expect.objectContaining({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "data" }));
    expect(popup.isClosed()).toBe(true);
  } finally { popup.dispose(); }
});

test.each([true, false])("总关保留本站值 %s，点击不写存储，重开后可写", async (siteEnabled) => {
  const popup = await mountPopup(false, siteEnabled);
  try {
    const [globalSwitch, siteSwitch] = popup.switches();
    expect(siteSwitch.props.disabled).toBe(true);
    expect(siteSwitch.props["aria-checked"]).toBe(siteEnabled);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([]);
    expect(popup.stored.sites.youtube).toBe(siteEnabled);
    popup.click(globalSwitch);
    await popup.flush();
    expect(siteSwitch.props.disabled).toBe(false);
    expect(siteSwitch.props["aria-checked"]).toBe(siteEnabled);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([
      { enabled: true },
      { sites: { youtube: !siteEnabled, netflix: true, bilibili: true } }
    ]);
    expect(siteSwitch.props["aria-checked"]).toBe(!siteEnabled);
  } finally {
    popup.dispose();
  }
});

const actionButton = (popup: Awaited<ReturnType<typeof mountPopup>>) =>
  popup.buttons().filter((node) => node.props["data-bl2-part"] === "button");
const settingsRow = (popup: Awaited<ReturnType<typeof mountPopup>>) =>
  popup.buttons().find((node) => String(node.props.class ?? "").includes("settings-link"))!;

const embed = (host = "www.youtube.com") => ({
  ...youtubeState({ status: "ready" }), url: `https://${host}/embed/arj7oStGLkU`,
});
test.each([
  ["www.youtube.com", "https://example.com/article"],
  ["www.youtube-nocookie.com", ""],
])("活动嵌入 %s 只核验当前帧的站点，切换共用偏好并独立打开设置", async (host, tabUrl) => {
  const popup = await mountPopup(true, true, embed(host), {
    tabUrl, backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
  });
  try {
    expect(popup.statusText()).toBe("popupStatusReady");
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupYouTubeEmbed", "settings"]);
    expect(popup.checkedPermissions).toEqual([{ origins: [`https://${host}/*`] }]);
    expect(popup.probes).toContainEqual([1, { type: "BILAYER_GET_YOUTUBE_EMBED_STATE" }]);
    popup.click(popup.switches()[1]);
    await popup.flush();
    expect(popup.writes).toEqual([{ sites: { youtube: false, netflix: true, bilibili: true } }]);
    expect(popup.statusText()).toBe("popupStatusSiteOff");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.delivered).toEqual([]);
    expect(popup.standalone).toEqual([{ url: "safari-web-extension://popup-test/settings.html?tab=subtitles" }]);
  } finally { popup.dispose(); }
});

test("嵌入播放器关闭本片字幕与关闭整个站点分开呈现", async () => {
  const popup = await mountPopup(true, true, { ...embed(), embedOff: true }, { tabUrl: "" });
  try {
    expect(popup.statusText()).toBe("popupEmbedOff");
    expect(popup.switches()[1].props["aria-checked"]).toBe(true);
  } finally { popup.dispose(); }
});

test.each([
  { ...embed(), mediaId: "youtube:anotherId" },
  { ...embed(), url: "https://example.org/embed/arj7oStGLkU" },
  { ...embed(), url: embed().url + "?origin=article" },
  youtubeState({ status: "ready" }),
])("第三方文章拒绝身份与嵌入路径不符的回包 %#", async (state) => {
  const popup = await mountPopup(true, true, state, { tabUrl: "https://example.com/article" });
  try {
    expect(popup.statusText()).toBe("popupStatusUnsupported");
    expect(popup.checkedPermissions).toEqual([]);
    expect(popup.switches()).toHaveLength(1);
  } finally { popup.dispose(); }
});

test("嵌入帧在授权检查期间卸载，旧快照失效", async () => {
  const popup = await mountPopup(true, true, embed(), { tabUrl: "", refreshedState: null });
  try {
    expect(popup.statusText()).toBe("popupStatusUnsupported");
    expect(popup.switches()).toHaveLength(1);
  } finally { popup.dispose(); }
});

test("工具栏打开后嵌入帧消失，点击旧开关只刷新当前页面", async () => {
  const popup = await mountPopup(true, true, embed(), { tabUrl: "" });
  try {
    popup.setPageState(null);
    popup.click(popup.switches()[1]);
    await popup.flush();
    expect(popup.writes).toEqual([]);
    expect(popup.switches()).toHaveLength(1);
    expect(popup.statusText()).toBe("popupStatusUnsupported");
  } finally { popup.dispose(); }
});

test("顶层播放页不查询嵌入播放器", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }));
  try { expect(popup.probes).toEqual([[1, { type: "BILAYER_GET_STATE" }]]); }
  finally { popup.dispose(); }
});

describe.each([
  { siteId: "ted", tabUrl: "https://www.ted.com/talks/demo", origins: ["https://www.ted.com/*"] },
  {
    siteId: "vimeo",
    tabUrl: "https://player.vimeo.com/video/76979871",
    origins: ["https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*"],
  },
  {
    siteId: "vimeo",
    tabUrl: "https://vimeo.com/1252536313",
    origins: ["https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*"],
  },
])("工具栏逐站授权 $siteId", ({ siteId, tabUrl, origins }) => {
  test.each([false, true])("单次授权并启用后核对注册，失败态 %s", async (registrationFails) => {
    const popup = await mountPopup(true, false, null, {
      tabUrl, authorize: false, registrationFails,
    });
    try {
      expect(popup.statusText()).toBe("popupStatusUnauthorized");
      expect(popup.checkedPermissions).toEqual([{ origins }]);
      popup.click(actionButton(popup)[0]);
      await popup.flush();
      expect(popup.writes).toEqual([{ sites: { youtube: false, netflix: true, bilibili: true, [siteId]: true } }]);
      expect(popup.messages).toEqual([{ type: "BILAYER_SYNC_SITE_ACCESS" }]);
      expect(popup.switches()[1].props["aria-checked"]).toBe(true);
      expect(popup.statusText()).toBe(registrationFails ? "subtitlesSiteUnavailable" : "popupStatusUnavailable");
    } finally { popup.dispose(); }
  });

  test("拒绝授权不改站点意愿或发送注册请求", async () => {
    const popup = await mountPopup(true, true, null, {
      tabUrl, authorize: false, request: "deny",
    });
    try {
      popup.click(actionButton(popup)[0]);
      await popup.flush();
      expect(popup.writes).toEqual([]);
      expect(popup.messages).toEqual([]);
      expect(popup.statusText()).toBe("popupAllowFailed");
    } finally { popup.dispose(); }
  });

  test.each([false, true])("工具栏按授权和启用结果选择抽屉或独立设置，已授权 %s", async granted => {
    const popup = await mountPopup(true, true, null, {
      tabUrl, authorize: false, backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
    });
    try {
      if (granted) {
        popup.click(actionButton(popup)[0]);
        await popup.flush();
      }
      popup.click(settingsRow(popup));
      await popup.flush();
      expect(popup.isClosed()).toBe(true);
      expect(popup.delivered.map(({ tabId }) => tabId)).toEqual(granted ? [1] : []);
      expect(popup.standalone).toHaveLength(granted ? 0 : 1);
      if (granted) expect(await popup.authorizeDrawer(popup.delivered[0].message.url!)).toMatchObject({ ok: true });
    } finally { popup.dispose(); }
  });
});

test("任一状态都只有四行：就绪、未授权、读取失败、操作失败", async () => {
  const ready = await mountPopup(true, true, youtubeState({ status: "ready" }));
  const unauthorized = await mountPopup(true, true, null, { authorize: false });
  const readFailure = await mountPopup(true, true, null, { readFails: true });
  const actionFailure = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    writeFails: true,
  });
  try {
    for (const popup of [ready, unauthorized, readFailure, actionFailure]) {
      expect(popup.rows()).toHaveLength(4);
    }
    actionFailure.click(actionFailure.switches()[0]);
    await actionFailure.flush();
    expect(actionFailure.rows()).toHaveLength(4);
    expect(actionFailure.statusText()).toBe("popupSaveFailed");
  } finally {
    for (const popup of [ready, unauthorized, readFailure, actionFailure]) popup.dispose();
  }
});

test("保存失败保留旧值，错误与重试留在第三行并可重试成功", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    writeFails: true,
  });
  try {
    const [globalSwitch] = popup.switches();
    popup.click(globalSwitch);
    await popup.flush();
    expect(popup.stored.enabled).toBe(true);
    expect(globalSwitch.props["aria-checked"]).toBe(true);
    expect(popup.statusText()).toBe("popupSaveFailed");
    expect(popup.indicator()).toEqual({ tone: "error", status: "error", symbol: "×" });
    popup.setWriteFails(false);
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.writes).toEqual([{ enabled: false }]);
    expect(popup.stored.enabled).toBe(false);
    expect(popup.statusText()).toBe("popupStatusDisabled");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("设置读取失败用行内 Reread，重读成功后回到已知状态", async () => {
  const popup = await mountPopup(true, true, null, { readFails: true });
  try {
    expect(popup.statusText()).toBe("popupReadFailed");
    expect(popup.indicator()).toEqual({ tone: "error", status: "error", symbol: "×" });
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "settings"]);
    popup.setReadFails(false);
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusUnavailable");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("授权忙时禁用动作，拒绝后错误留行内并可重试成功", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    authorize: false,
    request: "hold",
  });
  try {
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupAuthBusy");
    expect(actionButton(popup)[0].props["aria-busy"]).toBe(true);
    expect(actionButton(popup)[0].props.disabled).toBe(true);
    popup.completeRequest(false);
    await popup.flush();
    expect(popup.statusText()).toBe("popupAllowFailed");
    expect(popup.rows()).toHaveLength(4);
    popup.setRequestMode("grant");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusReady");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("Firefox Promise API completes the popup permission, storage and settings actions", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    promiseOnly: true,
    authorize: false,
  });
  try {
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusReady");
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.writes).toEqual([{ enabled: false }]);
    expect(popup.statusText()).toBe("popupStatusDisabled");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
  } finally {
    popup.dispose();
  }
});

test("总关时不出现授权动作：先报停用", async () => {
  const popup = await mountPopup(false, true, null, { authorize: false });
  try {
    expect(popup.statusText()).toBe("popupStatusDisabled");
    expect(popup.indicator()).toEqual({ tone: "neutral", status: "disabled", symbol: "—" });
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("打开设置失败也只用第三行的错误与重试", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    settingsOpen: false,
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.rows()).toHaveLength(4);
    expect(actionButton(popup)).toHaveLength(1);
    expect(popup.isClosed()).toBe(false);
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 打开自己显示的视频，后台窗口不同也不误投递；仅 content ack 后关闭", async () => {
  const popup = await mountPopup(true, true, {
    url: "https://www.netflix.com/watch/80000001",
    siteId: "netflix", mediaId: "netflix:80000001", contextKey: "netflix:80000001",
    subtitleAvailability: "available",
    resolved: { first: { status: "ready" }, second: { status: "ready" } },
  }, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
    holdDrawerAck: true,
  });
  try {
    expect(popup.indicator().status).toBe("ready");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.delivered.map(({ tabId }) => tabId)).toEqual([1]);
    expect(popup.standalone).toEqual([]);
    expect(popup.isClosed()).toBe(false);
    popup.completeDrawerAck(true);
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    const url = popup.delivered[0]!.message.url!;
    expect(await popup.authorizeDrawer(url)).toMatchObject({ ok: true });
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 显示的上下文已经换片时拒绝旧目标，不打开另一 tab 或独立窗口", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
  });
  try {
    popup.setTabUrl("https://www.netflix.com/watch/80000003");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.navigationResults).toEqual([{ ok: false, errorCode: "context_changed" }]);
    expect(popup.delivered).toEqual([]);
    expect(popup.standalone).toEqual([]);
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.isClosed()).toBe(false);
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 定向 content 拒绝时保留真实失败，行内重试仍指向同片并等待 ack", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
    holdDrawerAck: true,
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    popup.completeDrawerAck(false);
    await popup.flush();
    expect(popup.navigationResults).toEqual([{ ok: false, errorCode: "unavailable" }]);
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.isClosed()).toBe(false);
    popup.click(actionButton(popup)[0]!);
    await popup.flush();
    expect(popup.delivered.map(({ tabId }) => tabId)).toEqual([1, 1]);
    expect(popup.isClosed()).toBe(false);
    popup.completeDrawerAck(true);
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    expect(popup.standalone).toEqual([]);
  } finally {
    popup.dispose();
  }
});

test("非播放页 popup 保留独立设置语义，不借后台另一播放 tab 展开抽屉", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/browse",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    expect(popup.delivered).toEqual([]);
    expect(popup.standalone).toEqual([{ url: "safari-web-extension://popup-test/settings.html?tab=subtitles" }]);
  } finally {
    popup.dispose();
  }
});

test("中文界面的保存失败正文为中文", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    language: "zh",
    writeFails: true,
  });
  try {
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.statusText()).toBe(zhLocale.popupSaveFailed);
    expect(popup.statusText()).toContain("更改未保存");
  } finally {
    popup.dispose();
  }
});

test("Tab 顺序为全局 → 本站 → 设置", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }));
  try {
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "settings"]);
  } finally {
    popup.dispose();
  }
});

test("未授权时本站开关仍可写意愿，授权与意愿分离", async () => {
  const popup = await mountPopup(true, true, null, { authorize: false });
  try {
    const siteSwitch = popup.switches()[1];
    expect(siteSwitch.props.disabled).toBe(false);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([
      { sites: { youtube: false, netflix: true, bilibili: true } },
    ]);
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
  } finally {
    popup.dispose();
  }
});

test("停用区分总关与本站关文案，中文界面同为中文", async () => {
  const globalOff = await mountPopup(false, true);
  const siteOff = await mountPopup(true, false);
  const siteOffZh = await mountPopup(true, false, null, { language: "zh" });
  try {
    expect(globalOff.statusText()).toBe("popupStatusDisabled");
    expect(siteOff.statusText()).toBe("popupStatusSiteOff");
    expect(siteOffZh.statusText()).toBe(zhLocale.popupStatusSiteOff);
    expect(siteOffZh.statusText()).toContain("已在此站点关闭");
  } finally {
    for (const popup of [globalOff, siteOff, siteOffZh]) popup.dispose();
  }
});
