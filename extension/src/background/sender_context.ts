// [INPUT]: 站点路由、浏览器标签与 Bilibili 轨道服务。
// [OUTPUT]: 提供后台发送方授权、播放身份核验与 Bilibili 字幕入口。
// [POS]: 绑定浏览器消息发送方与播放路由，供后台各服务复核。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as siteRegistry from "../siteRegistry";
import * as bilibiliContext from "./bilibili_context";
import type { PagePlayerRequest, PagePlayerResponse } from "./bilibili_context";
import type { VerifiedContext } from "./japanese_annotation_service";
import { isRecord, type JsonObject } from "./types";

/** 与 content/bilibiliTracks 的四个读取键同名；这里是后台安全投影的白名单副本。 */
const READ_NOTICE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  bridge_unavailable: "bilibiliUnreadBridgeUnavailable",
  native_unobserved: "bilibiliUnreadNativeUnobserved",
  identity_mismatch: "bilibiliUnreadIdentityMismatch",
  login_required: "bilibiliUnreadLoginRequired"
});
/** 消息发送方的最小结构：真实 MessageSender 与注音服务的 ContentSender 都满足 */
export interface Sender {
  id?: string;
  url?: string;
  origin?: string;
  frameId?: number;
  tab?: { id?: number; url?: string; title?: string; incognito?: boolean; pendingUrl?: string };
}

export function createSenderContext({ runtime, bilibiliService }: {
  runtime: typeof chrome;
  bilibiliService: ReturnType<typeof bilibiliContext.createService>;
}) {
  const SETTINGS_PAGE = "settings.html";
  const ONBOARDING_PAGE = "onboarding.html";
  const POPUP_PAGE = "popup.html";
  let bilibiliPageRequestSeq = 0;
  async function verifyJapaneseAnnotationContext(sender: Sender, contextKey: unknown): Promise<VerifiedContext | null> {
    if (sender?.id !== runtime.runtime.id || !Number.isSafeInteger(sender?.tab?.id) || sender?.frameId !== 0
        || typeof sender?.url !== "string") return null;
    const eventRoute = siteRegistry.siteForUrl(sender?.tab?.url ?? "");
    const liveUrl = await currentSenderTabUrl(sender);
    const liveRoute = siteRegistry.siteForUrl(liveUrl);
    if (!eventRoute?.isPlaybackPage || eventRoute.contextKey !== contextKey
        || !liveRoute?.isPlaybackPage || liveRoute.contextKey !== contextKey) return null;
    if (siteRegistry.siteForUrl(sender.url)?.contextKey !== contextKey) return null;
    const mediaId = await verifiedMediaIdFromSender(sender, contextKey);
    if (!mediaId || (liveRoute.mediaId && liveRoute.mediaId !== mediaId)
        || siteRegistry.siteForUrl(await currentSenderTabUrl(sender))?.contextKey !== contextKey) return null;
    return { mediaId, contextKey: eventRoute.contextKey };
  }
  async function getBilibiliContext(message: JsonObject, sender: Sender): Promise<JsonObject> {
    const pageUrl = await currentSenderTabUrl(sender);
    const route = bilibiliContext.parsePlaybackUrl(pageUrl);
    if (sender?.id !== runtime.runtime.id || !route || route.contextKey !== message.contextKey) {
      return {
        ok: false,
        errorCode: "configuration",
        readDiagnostic: { stage: "context", reason: "route_mismatch" }
      };
    }
    const context = await bilibiliService.resolve(
      pageUrl,
      route.contextKey,
      (request) => requestBilibiliPagePlayer(sender, pageUrl, request),
      String(sender.tab?.id)
    );
    if (!context.ok) {
      if (!bilibiliContext.routeMatches(await currentSenderTabUrl(sender), route.contextKey)) {
        return {
          ok: false,
          errorCode: "context_changed",
          readDiagnostic: { stage: "context", reason: "page_changed" }
        };
      }
      return {
        ok: false,
        errorCode: context.errorCode ?? "context_changed",
        readDiagnostic: context.readDiagnostic ?? { stage: "background", reason: "request_failed" }
      };
    }
    if (!bilibiliContext.routeMatches(await currentSenderTabUrl(sender), route.contextKey)) {
      return {
        ok: false,
        errorCode: "context_changed",
        readDiagnostic: { stage: "context", reason: "page_changed" }
      };
    }
    return {
      ok: true,
      contextKey: context.contextKey,
      mediaId: context.mediaId,
      watchId: context.watchId,
      page: context.page,
      cid: context.cid,
      availability: context.availability,
      readDiagnostic: context.readDiagnostic,
      tracksUnread: context.tracksUnread,
      tracks: context.tracks.map(({ key, label, language, type }) => ({ key, label, language, type }))
    };
  }

  function subtitleAccess(sender: Sender | undefined) {
    const tab = sender?.tab;
    if (!sender || sender.id !== runtime.runtime.id || !tab || tab.incognito === true || tab.pendingUrl ||
        (sender.frameId !== undefined && sender.frameId !== 0)) return null;
    const route = siteRegistry.siteForUrl(tab.url);
    if (!route?.isPlaybackPage) return null;
    const origin = new URL(route.url).origin;
    const matchesPlayback = (url: unknown) => {
      const candidate = siteRegistry.siteForUrl(url);
      return candidate?.isPlaybackPage === true && candidate.contextKey === route.contextKey &&
        new URL(candidate.url).origin === origin;
    };
    if ((sender.url !== undefined && !matchesPlayback(sender.url)) ||
        (sender.origin !== undefined && sender.origin !== origin)) return null;

    // 兼容只提供 tab.url 的旧发送方。内容脚本只注册在顶帧；浏览器给出的帧与来源字段始终参与校验。
    const tabId = tab.id;
    const legacyTab = tabId === undefined && sender.frameId === undefined &&
      sender.url === undefined && sender.origin === undefined;
    if (!legacyTab && (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0)) return null;
    return {
      route,
      async isCurrent() {
        if (tabId === undefined) return true;
        const live = await currentTab(tabId);
        return Boolean(live && live.incognito !== true && !live.pendingUrl && matchesPlayback(live.url));
      },
    };
  }

  async function fetchBilibiliSubtitle(message: JsonObject, sender: Sender): Promise<JsonObject> {
    const access = subtitleAccess(sender);
    const mediaId = claimedMediaId(message);
    if (!access || sender.tab?.id === undefined || access.route.siteId !== "bilibili" ||
        access.route.contextKey !== message.contextKey ||
        !mediaId.startsWith("bilibili:") || typeof message.trackKey !== "string" || message.trackKey.length > 200 ||
        !await access.isCurrent()) {
      return { ok: false, errorCode: "configuration" };
    }
    const { url: pageUrl, contextKey } = access.route;
    const response = await bilibiliService.fetchTrack(
      pageUrl,
      contextKey,
      mediaId,
      message.trackKey,
      (request) => requestBilibiliPagePlayer(sender, pageUrl, request, access.isCurrent),
      undefined,
      String(sender.tab?.id),
      access.isCurrent
    );
    if (!await access.isCurrent() || (!response.ok && response.errorCode === "context_changed")) {
      return { ok: false, errorCode: "context_changed" };
    }
    if (!response.ok) return {
      ok: false,
      status: response.status ?? 0,
      error: response.errorCode ?? "subtitle_unavailable",
      readDiagnostic: sanitizeBilibiliReadDiagnostic(response.readDiagnostic)
    };
    return { ok: true, status: response.status, contentType: response.contentType, text: response.text };
  }

  function sanitizeBilibiliReadDiagnostic(value: unknown): JsonObject | null {
    const stages = new Set(["context", "pagelist", "player", "tracks", "subtitle", "background"]);
    const reasons = new Set([
      "route_mismatch", "page_changed", "request_failed", "http_error", "response_unreadable",
      "api_rejected", "page_unavailable", "identity_mismatch", "login_required", "list_unreadable",
      "login_state_unreadable", "tracks_unrecognized", "track_unavailable", "subtitle_url_untrusted",
      "subtitle_too_large", "no_cues", "none", "available",
      // 两个能力边界原因：桥未安装 / 未观察到原生响应；它们不是“无字幕”的证据。
      "native_unobserved", "bridge_unavailable"
    ]);
    if (!isRecord(value) || typeof value.stage !== "string" || !stages.has(value.stage)
        || typeof value.reason !== "string" || !reasons.has(value.reason)) return null;
    const status = Number(value.httpStatus);
    const trackLookup = value.stage === "tracks" && value.reason === "track_unavailable"
      ? sanitizeBilibiliTrackLookup(value.trackLookup) : null;
    // noticeKey 只允许 content 的四个读取键：后台不转述页面自造文案。
    const noticeKey = READ_NOTICE_KEYS[value.reason];
    return {
      stage: value.stage,
      reason: value.reason,
      ...(noticeKey ? { noticeKey } : {}),
      ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { httpStatus: status } : {}),
      ...(trackLookup ? { trackLookup } : {})
    };
  }

  function sanitizeBilibiliTrackLookup(value: unknown): JsonObject | null {
    const trackKeyPattern = /^bilibili:[\w.-]{1,80}:[\w-]{1,32}:[\w.-]{1,65}$/;
    if (!isRecord(value) || value.source !== "native-wbi") return null;
    const count = Number(value.availableTrackCount);
    if (!Number.isInteger(count) || count < 0 || count > 128 || !Array.isArray(value.availableTrackKeys)) return null;
    const availableTrackKeys = value.availableTrackKeys.slice(0, 8)
      .filter((key: unknown) => typeof key === "string" && trackKeyPattern.test(key));
    const requestedTrackKey = typeof value.requestedTrackKey === "string" && trackKeyPattern.test(value.requestedTrackKey)
      ? value.requestedTrackKey : "";
    return {
      source: "native-wbi",
      ...(requestedTrackKey ? { requestedTrackKey } : {}),
      availableTrackCount: count,
      availableTrackKeys
    };
  }

  async function requestBilibiliPagePlayer(
    sender: Sender,
    expectedPageUrl: string,
    { route, cid }: PagePlayerRequest,
    isCurrent = async () => bilibiliContext.routeMatches(await currentSenderTabUrl(sender), route.contextKey),
  ): Promise<PagePlayerResponse> {
    const tabId = sender?.tab?.id;
    if (sender?.id !== runtime.runtime.id || typeof tabId !== "number" || !Number.isSafeInteger(tabId) ||
        !bilibiliContext.routeMatches(expectedPageUrl, route.contextKey) || !Number.isSafeInteger(cid) || cid < 1) {
      return { ok: false, reason: "page_changed" };
    }
    if (!await isCurrent()) return { ok: false, reason: "page_changed" };

    const requestId = createBilibiliPageRequestId();
    const response = await sendBilibiliPageRequest(tabId, {
      type: "BILAYER_READ_BILIBILI_PLAYER_V2",
      requestId,
      contextKey: route.contextKey,
      cid
    });
    if (!await isCurrent()) return { ok: false, reason: "page_changed" };
    if (response?.ok === false && response.requestId == null) {
      const safeReason = typeof response.reason === "string"
        && new Set(["request_failed", "page_changed", "http_error", "response_unreadable"]).has(response.reason)
        ? response.reason : "request_failed";
      return { ok: false, reason: safeReason, status: response.status ?? null };
    }
    if (!response || response.requestId !== requestId || response.contextKey !== route.contextKey) {
      return { ok: false, reason: "response_unreadable", status: response?.status ?? null };
    }
    return response;
  }

  function createBilibiliPageRequestId() {
    bilibiliPageRequestSeq = (bilibiliPageRequestSeq + 1) % Number.MAX_SAFE_INTEGER;
    return "bili-player-" + Date.now().toString(36) + "-" + bilibiliPageRequestSeq.toString(36);
  }

  function sendBilibiliPageRequest(tabId: number, message: JsonObject): Promise<JsonObject | null> {
    return new Promise<JsonObject | null>((resolve) => {
      if (typeof runtime.tabs?.sendMessage !== "function") {
        resolve({ ok: false, reason: "request_failed" });
        return;
      }
      let settled = false;
      const timeout = setTimeout(() => finish({ ok: false, reason: "request_failed" }), 9500);
      function finish(response: unknown) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(isRecord(response) ? response : null);
      }
      try {
        void runtime.tabs.sendMessage(tabId, message, { frameId: 0 })
          .then(finish, () => finish({ ok: false, reason: "request_failed" }));
      } catch {
        finish({ ok: false, reason: "request_failed" });
      }
    });
  }

  async function currentSenderTabUrl(sender: Sender | undefined): Promise<string> {
    const tabId = sender?.tab?.id;
    if (sender?.id !== runtime.runtime.id || typeof tabId !== "number" || !Number.isSafeInteger(tabId)) return "";
    return currentTabUrl(tabId);
  }

  function mediaIdFromSender(sender: Sender | undefined): string {
    return siteRegistry.mediaIdFromUrl(sender?.tab?.url ?? "");
  }
  async function verifiedMediaIdFromSender(sender: Sender, contextKey: unknown): Promise<string> {
    const mediaId = mediaIdFromSender(sender);
    if (mediaId) return mediaId;
    if (sender?.id !== runtime.runtime.id) return "";
    const pageUrl = await currentSenderTabUrl(sender);
    const route = bilibiliContext.parsePlaybackUrl(pageUrl);
    if (!route || route.contextKey !== contextKey) return "";
    const context = await bilibiliService.resolve(
      pageUrl,
      contextKey,
      (request) => requestBilibiliPagePlayer(sender, pageUrl, request),
      String(sender.tab?.id)
    );
    return context.ok && bilibiliContext.routeMatches(await currentSenderTabUrl(sender), route.contextKey)
      ? context.mediaId : "";
  }
  function isPotentialContentSender(sender: Sender | undefined): boolean {
    if (sender?.id !== runtime.runtime.id) return false;
    if (mediaIdFromSender(sender)) return true;
    return Boolean(bilibiliContext.parsePlaybackUrl(sender?.tab?.url ?? ""));
  }
  function claimedMediaId(message: JsonObject | null | undefined): string {
    const value = message?.mediaId;
    return siteRegistry.isValidMediaId(value) ? String(value) : "";
  }
  /* ---------------------------------------------------------------
   * 自有页面判定：身份 + 规范化 URL
   * 新 UI 页面会携带 ?tab= 与 #hash，因此先去掉 query/hash 再做精确比较；
   * 仍要求 sender.id 属于本扩展，前缀相同的路径（settings.html.evil）不会通过。
   * --------------------------------------------------------------- */
  function stripQueryAndHash(url: unknown): string {
    return typeof url === "string" ? url.split(/[?#]/, 1)[0] : "";
  }
  function isOwnPage(sender: Sender | undefined, page: string): boolean {
    return sender?.id === runtime.runtime.id && stripQueryAndHash(sender.url) === runtime.runtime.getURL(page);
  }
  function isSettingsSender(sender: Sender | undefined): boolean {
    return isOwnPage(sender, SETTINGS_PAGE);
  }

  async function currentTab(tabId: number): Promise<chrome.tabs.Tab | undefined> {
    if (typeof runtime.tabs?.get !== "function") return undefined;
    try { return await runtime.tabs.get(tabId); } catch { return undefined; }
  }

  async function currentTabUrl(tabId: number): Promise<string> {
    const tab = await currentTab(tabId);
    return typeof tab?.url === "string" ? tab.url : "";
  }
  // AI 就绪度只对活动 Netflix/YouTube 播放页、设置页与新手引导开放；popup 只读播放页状态，不测服务。
  function isReadinessSender(sender: Sender | undefined): boolean {
    return isPotentialContentSender(sender) || isAllowedTestSender(sender);
  }
  // 服务增改删选、探测与模型发现共用设置 / 欢迎页授权；popup 不持有服务草稿。
  function isAllowedTestSender(sender: Sender | undefined): boolean {
    return isOwnPage(sender, SETTINGS_PAGE) || isOwnPage(sender, ONBOARDING_PAGE);
  }
  // 自有 UI 页面（设置 / 欢迎 / 工具栏 popup）可打开设置；popup 需要这一条精确入口。
  function isOwnUiSender(sender: Sender | undefined): boolean {
    return isAllowedTestSender(sender) || isOwnPage(sender, POPUP_PAGE);
  }

  /**
   * 页面自报的 mediaId/contextKey 必须与 sender 当前播放身份一致。
   * 事件 URL 是浏览器填写的事实；tab 实时 URL 可读时以实时路由复核，换片后旧消息拿不到本片许可。
   * Netflix / YouTube 的 mediaId 直接由路由推导，不需要额外网络；Bilibili 的尾段是 CID，
   * 只有 pagelist 能证明，这里复用 REGISTER/READ 同一份身份证明，证明不出来就不认可。
   */
  async function verifiedPlaybackMediaId(sender: Sender, claimed: unknown, contextKey: unknown): Promise<string> {
    if (sender?.id !== runtime.runtime.id || typeof contextKey !== "string" || !contextKey) return "";
    const canonical = claimedMediaId({ mediaId: claimed });
    if (!canonical) return "";
    const eventRoute = siteRegistry.siteForUrl(sender?.tab?.url ?? "");
    if (!eventRoute?.isPlaybackPage || eventRoute.contextKey !== contextKey) return "";
    const liveUrl = await currentSenderTabUrl(sender);
    if (liveUrl) {
      const liveRoute = siteRegistry.siteForUrl(liveUrl);
      if (!liveRoute?.isPlaybackPage || liveRoute.contextKey !== contextKey) return "";
    }
    if (eventRoute.siteId !== "bilibili") return canonical === eventRoute.mediaId ? canonical : "";
    // 后台规范 mediaId 恒为 bilibili:BV…:CID；av 路由的 watchId 是 aid，前缀核对无意义。
    // 能核对前缀时先本地拒绝，否则以 pagelist/CID 证明出的身份做最终相等判断。
    if (eventRoute.watchId.startsWith("BV") && !canonical.startsWith("bilibili:" + eventRoute.watchId + ":")) return "";
    return await verifiedMediaIdFromSender(sender, contextKey) === canonical ? canonical : "";
  }

  /**
   * 派发前复核：实时 tab 仍是同一播放页。实时 URL 读不到时沿用事件 URL 的授权结论，
   * 与 verifiedPlaybackMediaId 同一边界；读得到就必须指向同一 contextKey（无 contextKey 时比规范 mediaId）。
   */
  async function stillOnPlaybackContext(sender: Sender, mediaId: unknown, contextKey: unknown): Promise<boolean> {
    if (sender?.id !== runtime.runtime.id) return false;
    const liveUrl = await currentSenderTabUrl(sender);
    if (!liveUrl) return true;
    const liveRoute = siteRegistry.siteForUrl(liveUrl);
    if (!liveRoute?.isPlaybackPage) return false;
    return typeof contextKey === "string" && contextKey ? liveRoute.contextKey === contextKey : liveRoute.mediaId === mediaId;
  }

  return { verifyJapaneseAnnotationContext, getBilibiliContext, fetchBilibiliSubtitle, subtitleAccess,
    currentSenderTabUrl, currentTabUrl, mediaIdFromSender, verifiedMediaIdFromSender, verifiedPlaybackMediaId,
    stillOnPlaybackContext, isPotentialContentSender, claimedMediaId, stripQueryAndHash, isOwnPage, isSettingsSender,
    isReadinessSender, isAllowedTestSender, isOwnUiSender };
}
