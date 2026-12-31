// [INPUT]: YouTube 播放器 API、当前帧路由与同窗口请求。
// [OUTPUT]: 提供脱敏轨道和正文响应。
// [POS]: 在 watch 和 embed 文档内执行原生字幕事务。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  installYouTubeCaptionSelection,
  type YouTubeActiveCueTransaction, type YouTubeCaptionIdentity, type YouTubeExpectedSelection,
  type YouTubeNativeTrack, type YouTubePlayer, type YouTubePlayerResponse,
  type YouTubeReadSelectionResult, type YouTubeRestorableSelection
} from "./youtube-selection-bridge";

interface YouTubeWindow extends Window {
  __BilayerYouTubeBridgeInstalled?: boolean;
  XMLHttpRequest?: typeof XMLHttpRequest;
  ytInitialPlayerResponse?: unknown;
}
interface CueBodyRequest { requestId: string; videoId: string; identity?: unknown }
interface CueBodyCapture { text?: string; error?: string }
interface Json3ReadResult { text?: string; tooLarge?: true }
interface NativeXhrTap { restore: () => void }
interface ParsedTimedtextRequest { language: string; kind: string; translationLanguageCode: string; format: string }
interface CueTransaction extends YouTubeActiveCueTransaction {
  requestId: string; videoId: string; routeEpoch: number; identity: YouTubeCaptionIdentity;
  player: YouTubePlayer | null; targetEntry: YouTubeNativeTrack | null; restore: YouTubeRestorableSelection | null;
  target: YouTubeCaptionIdentity | null; cancelled: boolean; userChanged: boolean;
  resolveBody: ((value: CueBodyCapture | null) => void) | null;
  bodyTimer: ReturnType<typeof setTimeout> | undefined; tap: NativeXhrTap | null;
  mutationAttempted: boolean; intermediateOff: boolean; restoring: boolean;
}
interface SanitizedCaptionTrack {
  languageCode: string; name: string; kind?: "asr"; vssId?: string; isTranslatable?: boolean; displayName?: string;
}
interface SafeJson3Event {
  tStartMs?: number; dDurationMs?: number; wWinId?: number | string;
  aAppend?: boolean | number; segs?: Array<{ utf8: string }>;
}

export function installYouTubePageBridge(): void {
  const SOURCE = "bilayer-bridge";
  const MAX_TRACKS = 128;
  const MAX_TRANSLATION_LANGUAGES = 256;
  const MAX_URL_LENGTH = 8192;
  const MAX_CUE_BODY_LENGTH = 2_000_000;
  const MAX_JSON3_EVENTS = 20_000;
  const MAX_JSON3_SEGMENTS = 100_000;
  const MAX_NATIVE_XHR_LISTENERS = 8;
  const SELECTION_TIMEOUT_MS = 1800;
  const TRACK_LOOKUP_TIMEOUT_MS = 1800;
  const BODY_TIMEOUT_MS = 4000;
  const RESTORE_TIMEOUT_MS = 1800;
  const POLL_MS = 50;
  const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
  const REQUEST_ID_PATTERN = /^youtube:[A-Za-z0-9_-]{6,64}:[1-9][0-9]{0,14}$/;
  const CUE_REQUEST_ID_PATTERN = /^youtube-cue:[A-Za-z0-9_-]{6,64}:[1-9][0-9]{0,14}$/;
  const win = window as YouTubeWindow;
  let activeCueRead: CueTransaction | null = null;
  let routeEpoch = 0;
  let subscribedPlayer: YouTubePlayer | null = null;

  if (win.parent && win.parent !== win && !embedVideoId()) return;
  if (win.__BilayerYouTubeBridgeInstalled) return;
  win.__BilayerYouTubeBridgeInstalled = true;

  const selection = installYouTubeCaptionSelection({
    window: win, currentPageVideoId, currentPlayer, currentPlayerResponse, isUsableResponse, getNativeTracklist,
    routeEpoch: () => routeEpoch,
    getActiveCueTransaction: () => activeCueRead,
    onExternalSelectionDuringTransaction() {
      if (!activeCueRead || activeCueRead.cancelled) return;
      activeCueRead.userChanged = true;
      activeCueRead.resolveBody?.(null);
    }
  });

  win.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== win || event.origin !== win.location.origin) return;
    const data = asRecord(event.data);
    if (!data || data.source !== SOURCE) return;
    if (data.type === "query-youtube-caption-tracks") {
      if (typeof data.requestId === "string" && REQUEST_ID_PATTERN.test(data.requestId)) publishCurrentTracks(data.requestId);
      return;
    }
    if (data.type === "read-youtube-caption-body") {
      if (typeof data.requestId === "string" && CUE_REQUEST_ID_PATTERN.test(data.requestId) &&
          typeof data.videoId === "string" && VIDEO_ID_PATTERN.test(data.videoId)) {
        void readCaptionBody({ requestId: data.requestId, videoId: data.videoId, identity: data.identity });
      }
    }
  });

  function ensureSelectionSubscription(): void {
    const player = currentPlayer();
    if (!player || player === subscribedPlayer) return;
    if (selection.subscribe(player)) subscribedPlayer = player;
  }

  const advanceRouteEpoch = (): void => {
    routeEpoch += 1;
    subscribedPlayer = null;
    if (activeCueRead) {
      activeCueRead.cancelled = true;
      activeCueRead.resolveBody?.(null);
    }
    ensureSelectionSubscription();
  };
  ensureSelectionSubscription();
  win.addEventListener("yt-navigate-start", advanceRouteEpoch);
  win.addEventListener("popstate", advanceRouteEpoch);
  win.addEventListener("pagehide", advanceRouteEpoch);
  win.addEventListener("yt-page-data-updated", ensureSelectionSubscription);
  win.addEventListener("yt-player-updated", ensureSelectionSubscription);

  win.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== win || event.origin !== win.location.origin) return;
    const data = asRecord(event.data);
    if (!data || data.source !== SOURCE || data.type !== "cancel-youtube-caption-body") return;
    if (typeof data.requestId === "string" && activeCueRead?.requestId === data.requestId) {
      activeCueRead.cancelled = true;
      activeCueRead.resolveBody?.(null);
    }
  });

  function publishCurrentTracks(requestId: string): void {
    ensureSelectionSubscription();
    const videoId = currentPageVideoId();
    if (!videoId) return;
    const response = currentPlayerResponse();
    if (!isUsableResponse(response, videoId)) return;
    const renderer = response.captions?.playerCaptionsTracklistRenderer;
    const sourceTracks = renderer?.captionTracks;
    if (sourceTracks == null && !renderer) {
      win.postMessage({
        source: SOURCE, type: "youtube-caption-tracks",
        payload: { source: "youtube-player", videoId, requestId, reportedTrackCount: 0, captionTracks: [], ...recommendationPayload() }
      }, win.location.origin);
      return;
    }
    if (!Array.isArray(sourceTracks)) return;

    const captionTracks = sourceTracks.slice(0, MAX_TRACKS).flatMap((track) => {
      const safe = sanitizeTrack(track, videoId);
      return safe ? [safe] : [];
    });
    const tracklist = getNativeTracklist(currentPlayer());
    const enrichedTracks: SanitizedCaptionTrack[] = captionTracks.map((track) => {
      const matches = tracklist.filter((entry) => selection.sameBaseIdentity(entry, track));
      const native = matches.length === 1 ? matches[0] : null;
      return {
        ...track,
        ...(typeof track.isTranslatable === "boolean" ? { isTranslatable: track.isTranslatable } : {}),
        ...(native && typeof native.is_translateable === "boolean" ? { isTranslatable: native.is_translateable } : {}),
        ...(native && typeof native.displayName === "string" && native.displayName.trim()
          ? { displayName: boundedString(native.displayName, 160) } : {})
      };
    });
    win.postMessage({
      source: SOURCE, type: "youtube-caption-tracks",
      payload: {
        source: "youtube-player", videoId, requestId, reportedTrackCount: sourceTracks.length,
        captionTracks: enrichedTracks, translationLanguages: getNativeTranslationLanguages(currentPlayer()),
        ...recommendationPayload()
      }
    }, win.location.origin);
  }

  function recommendationPayload(): { recommendedCaptionIndex: number | null; audioLanguage: string | null; siteLanguage: string } {
    const facts = selection.recommendationFacts(currentPlayer());
    return {
      recommendedCaptionIndex: facts.recommendedCaptionIndex,
      audioLanguage: facts.audioLanguage,
      siteLanguage: win.document?.documentElement?.lang ?? ""
    };
  }

  function currentPlayerResponse(): YouTubePlayerResponse | null {
    const videoId = currentPageVideoId();
    try {
      const current = currentPlayer()?.getPlayerResponse?.();
      if (isUsableResponse(current, videoId)) return current;
      if (current && embedVideoId()) return null;
    } catch { /* 页面播放器尚未就绪时继续检查初始页面响应。 */ }
    const initial = win.ytInitialPlayerResponse;
    return isUsableResponse(initial, videoId) ? initial : null;
  }

  function currentPlayer(): YouTubePlayer | null {
    try { return (win.document?.getElementById("movie_player") as YouTubePlayer | null) ?? null; } catch { return null; }
  }

  function getNativeTracklist(player: YouTubePlayer | null): YouTubeNativeTrack[] {
    try {
      const list = player?.getOption?.("captions", "tracklist", { includeAsr: true });
      return Array.isArray(list) ? list.slice(0, MAX_TRACKS).filter((entry): entry is YouTubeNativeTrack => asRecord(entry) !== null) : [];
    } catch { return []; }
  }

  function getNativeTranslationLanguages(player: YouTubePlayer | null): Array<{ languageCode: string; languageName: string }> {
    try {
      const options = player?.getOption?.("captions", "translationLanguages");
      if (!Array.isArray(options)) return [];
      const seen = new Set<string>();
      return options.slice(0, MAX_TRANSLATION_LANGUAGES).flatMap((rawOption) => {
        const option = asRecord(rawOption);
        const languageCode = exactString(option?.languageCode, 32);
        const languageName = boundedString(option?.languageName, 120);
        if (!languageCode || !/^[\w-]{2,32}$/.test(languageCode) || !languageName || seen.has(languageCode)) return [];
        seen.add(languageCode);
        return [{ languageCode, languageName }];
      });
    } catch { return []; }
  }

  async function readCaptionBody(request: CueBodyRequest): Promise<void> {
    const videoId = currentPageVideoId();
    if (!videoId || videoId !== request.videoId || !isUsableResponse(currentPlayerResponse(), videoId)) {
      publishCueResult(request, "route_mismatch");
      return;
    }
    if (activeCueRead) { publishCueResult(request, "busy"); return; }
    const identity = selection.sanitizeIdentity(request.identity);
    if (!identity) { publishCueResult(request, "invalid_track"); return; }

    const player = currentPlayer();
    ensureSelectionSubscription();
    const transaction: CueTransaction = {
      requestId: request.requestId, videoId, routeEpoch, identity, player,
      targetEntry: null, restore: null, target: null, cancelled: false, userChanged: false,
      resolveBody: null, bodyTimer: undefined, tap: null,
      mutationAttempted: false, intermediateOff: false, restoring: false
    };
    activeCueRead = transaction;
    let body: CueBodyCapture | null = null;
    let resultCode = "unread";
    try {
      const lookup = await waitForNativeTrack(transaction);
      if (!lookup.entry) { resultCode = transaction.cancelled ? "cancelled" : lookup.error; return; }
      if (!isCurrentTransaction(transaction)) { resultCode = transaction.cancelled ? "cancelled" : "route_mismatch"; return; }
      transaction.targetEntry = lookup.entry;
      transaction.target = selection.selectionIdentity(identity);
      transaction.restore = selection.captureRestorableSelection(player, getNativeTracklist(player));
      if (!transaction.restore) { resultCode = "selection_unreadable"; return; }

      const bodyPromise = waitForBody(transaction);
      transaction.tap = installNativeXhrTap(transaction);
      if (!transaction.tap || !isCurrentTransaction(transaction)) { resultCode = "transport_unavailable"; return; }

      const currentSelection = selection.readSelection(player);
      const sameBaseActive = Boolean(
        currentSelection?.identity
        && currentSelection.identity.languageCode === transaction.identity.languageCode
        && currentSelection.identity.kind === transaction.identity.kind
        && (transaction.identity.vssId
          ? currentSelection.identity.vssId === transaction.identity.vssId
          : !currentSelection.identity.vssId && Boolean(transaction.identity.name)
            && currentSelection.identity.name === transaction.identity.name),
      );
      if (isRestorableExpected(transaction, transaction.target) || sameBaseActive) {
        transaction.mutationAttempted = true;
        transaction.intermediateOff = true;
        player?.setOption?.("captions", "track", {});
        if (!await waitForSelection(transaction, { off: true }, SELECTION_TIMEOUT_MS)) {
          resultCode = transaction.cancelled ? "cancelled" : "selection_failed";
          return;
        }
      }

      transaction.mutationAttempted = true;
      transaction.intermediateOff = true;
      player?.setOption?.("captions", "track", transaction.targetEntry);
      if (!await waitForSelection(transaction, transaction.target, SELECTION_TIMEOUT_MS)) {
        resultCode = transaction.cancelled ? "cancelled" : "selection_failed";
        return;
      }
      transaction.intermediateOff = false;
      body = await bodyPromise;
      if (transaction.userChanged) { resultCode = "user_changed"; body = null; return; }
      if (!body) { resultCode = transaction.cancelled ? "cancelled" : "body_unreadable"; return; }
      if (body.error) { resultCode = body.error; body = null; return; }
      if (!isCurrentTransaction(transaction) || !selection.selectionMatches(player, transaction.target)) {
        resultCode = "stale_or_user_changed"; body = null; return;
      }
      resultCode = "ok";
    } catch {
      resultCode = "read_failed";
      body = null;
    } finally {
      clearTimeout(transaction.bodyTimer);
      transaction.resolveBody?.(null);
      transaction.tap?.restore();
      if (transaction.mutationAttempted && transaction.restore && isRestorableContext(transaction)) {
        if (!isOwnedSelection(transaction)) {
          body = null;
          resultCode = "user_changed";
        } else if (!selection.selectionMatches(player, transaction.restore.expected)) {
          if (!await restoreSelection(transaction)) { body = null; resultCode = "restore_failed"; }
        }
      }
      const mayPublish = isRestorableContext(transaction) && Boolean(transaction.restore) &&
        selection.selectionMatches(player, transaction.restore?.expected ?? null);
      if (activeCueRead === transaction) activeCueRead = null;
      if (mayPublish && transaction.mutationAttempted && !transaction.userChanged) selection.settleTransaction(transaction);
      if (resultCode === "ok" && body && mayPublish) publishCueResult(request, "ok", body, identity);
      else publishCueResult(request, resultCode);
    }
  }

  async function waitForNativeTrack(transaction: CueTransaction): Promise<{ entry: YouTubeNativeTrack | null; error: string }> {
    const deadline = Date.now() + TRACK_LOOKUP_TIMEOUT_MS;
    let sawBaseTrack = false;
    while (Date.now() < deadline) {
      if (!isCurrentTransaction(transaction)) return { entry: null, error: "route_mismatch" };
      const matches = getNativeTracklist(transaction.player).filter((entry) => selection.sameBaseIdentity(entry, transaction.identity));
      if (matches.length === 1) {
        sawBaseTrack = true;
        const entry = selection.withTranslation(transaction.player, matches[0], transaction.identity.translationLanguageCode);
        if (entry) return { entry, error: "" };
      }
      await wait(POLL_MS);
    }
    return { entry: null, error: sawBaseTrack ? "translation_unavailable" : "track_unavailable" };
  }

  function isRestorableExpected(transaction: CueTransaction, expected: YouTubeExpectedSelection | null): boolean {
    const current = selection.readSelection(transaction.player);
    if (expected && "off" in expected && expected.off) return current?.off === true;
    return Boolean(current?.identity && expected && selection.sameSelectionIdentity(current.identity, expected));
  }

  function installNativeXhrTap(transaction: CueTransaction): NativeXhrTap | null {
    const maybePrototype = win.XMLHttpRequest?.prototype;
    if (!maybePrototype || typeof maybePrototype.open !== "function" || typeof maybePrototype.send !== "function") return null;
    const prototype = maybePrototype;
    const originalOpen = prototype.open;
    const originalSend = prototype.send;
    const urls = new WeakMap<XMLHttpRequest, ParsedTimedtextRequest | null>();
    const activeListeners = new Map<XMLHttpRequest, EventListener>();
    let active = true;
    let listenerCount = 0;

    function wrappedOpen(this: XMLHttpRequest, method: string, url: string | URL): void {
      detach(this);
      if (active) urls.set(this, parseNativeRequest(url, method, transaction.videoId));
      Reflect.apply(originalOpen, this, arguments);
    }

    function wrappedSend(this: XMLHttpRequest): void {
      const request = active ? (urls.get(this) ?? null) : null;
      if (request && listenerCount < MAX_NATIVE_XHR_LISTENERS && requestMatches(request, transaction)) {
        const xhr = this;
        const onLoadEnd: EventListener = () => {
          xhr.removeEventListener?.("loadend", onLoadEnd);
          activeListeners.delete(xhr);
          if (!active || activeCueRead !== transaction || transaction.cancelled || !isCurrentTransaction(transaction) ||
              !selection.selectionMatches(transaction.player, transaction.target)) return;
          const captured = readJson3Body(xhr);
          if (captured?.tooLarge) transaction.resolveBody?.({ error: "body_too_large" });
          else if (captured?.text) transaction.resolveBody?.({ text: captured.text });
        };
        try {
          xhr.addEventListener("loadend", onLoadEnd, { once: true });
          activeListeners.set(xhr, onLoadEnd);
          listenerCount += 1;
        } catch { activeListeners.delete(xhr); }
      }
      try { Reflect.apply(originalSend, this, arguments); } catch (error) { detach(this); throw error; }
    }

    try {
      prototype.open = wrappedOpen;
      prototype.send = wrappedSend;
    } catch {
      restore();
      return null;
    }
    return { restore };

    function restore(): void {
      if (!active) return;
      active = false;
      for (const [xhr, listener] of activeListeners) xhr.removeEventListener?.("loadend", listener);
      activeListeners.clear();
      if (prototype.open === wrappedOpen) prototype.open = originalOpen;
      if (prototype.send === wrappedSend) prototype.send = originalSend;
    }

    function detach(xhr: XMLHttpRequest): void {
      const listener = activeListeners.get(xhr);
      if (!listener) return;
      xhr.removeEventListener?.("loadend", listener);
      activeListeners.delete(xhr);
    }
  }

  function parseNativeRequest(value: unknown, method: unknown, videoId: string): ParsedTimedtextRequest | null {
    if (typeof value !== "string" || !value.includes("timedtext") || String(method).toUpperCase() !== "GET") return null;
    try {
      const url = new URL(value, win.location.origin);
      if (!isSafeTimedtextUrl(url)) return null;
      const videoIds = url.searchParams.getAll("v");
      if (videoIds.length !== 1 || videoIds[0] !== videoId) return null;
      const language = uniqueQueryValue(url.searchParams, "lang");
      const kind = uniqueQueryValue(url.searchParams, "kind");
      const translationLanguageCode = uniqueQueryValue(url.searchParams, "tlang");
      const format = uniqueQueryValue(url.searchParams, "fmt");
      return language === null || kind === null || translationLanguageCode === null || format !== "json3"
        ? null : { language, kind, translationLanguageCode, format };
    } catch { return null; }
  }

  function uniqueQueryValue(params: URLSearchParams, name: string): string | null {
    const values = params.getAll(name);
    if (values.length > 1) return null;
    if (values.length === 0) return "";
    const value = values[0];
    return typeof value === "string" && value.length <= 32 && value === value.trim() && (!value || /^[\w-]{1,32}$/.test(value))
      ? value : null;
  }

  function requestMatches(request: ParsedTimedtextRequest, transaction: CueTransaction): boolean {
    return request.language === transaction.identity.languageCode &&
      request.kind === transaction.identity.kind &&
      request.translationLanguageCode === transaction.identity.translationLanguageCode &&
      request.format === "json3";
  }

  function readJson3Body(xhr: XMLHttpRequest): Json3ReadResult | null {
    if (Number.isFinite(xhr.status) && (xhr.status < 200 || xhr.status >= 300)) return null;
    let text = "";
    try {
      const type = xhr.responseType;
      if (type === "" || type === "text") text = xhr.responseText;
      else if (type === "json" && xhr.response && typeof xhr.response === "object") {
        const serialized = serializeJson3Object(xhr.response);
        if (serialized.tooLarge) return serialized;
        text = serialized.text ?? "";
      }
    } catch { return null; }
    if (typeof text !== "string" || !text) return null;
    if (text.length > MAX_CUE_BODY_LENGTH) return { tooLarge: true };
    try {
      const sanitized = serializeJson3Object(JSON.parse(text));
      if (sanitized.tooLarge) return sanitized;
      return sanitized.text ? sanitized : null;
    } catch { return null; }
  }

  function serializeJson3Object(payload: unknown): Json3ReadResult {
    const record = asRecord(payload);
    if (!Array.isArray(record?.events) || record.events.length > MAX_JSON3_EVENTS) return { tooLarge: true };
    const events: SafeJson3Event[] = [];
    let segmentCount = 0;
    let textLength = 0;
    for (const rawEvent of record.events) {
      const event = asRecord(rawEvent);
      if (!event) continue;
      const safeEvent: SafeJson3Event = {};
      for (const key of ["tStartMs", "dDurationMs"] as const) {
        const value = event[key];
        if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) safeEvent[key] = value;
      }
      if ((typeof event.wWinId === "number" && Number.isSafeInteger(event.wWinId)) ||
          (typeof event.wWinId === "string" && event.wWinId.length <= 32)) safeEvent.wWinId = event.wWinId;
      if (typeof event.aAppend === "boolean" || (typeof event.aAppend === "number" && Number.isSafeInteger(event.aAppend))) {
        safeEvent.aAppend = event.aAppend;
      }
      if (Array.isArray(event.segs)) {
        segmentCount += event.segs.length;
        if (segmentCount > MAX_JSON3_SEGMENTS) return { tooLarge: true };
        safeEvent.segs = [];
        for (const rawSegment of event.segs) {
          const utf8 = typeof asRecord(rawSegment)?.utf8 === "string" ? (asRecord(rawSegment)?.utf8 as string) : "";
          textLength += utf8.length;
          if (textLength > MAX_CUE_BODY_LENGTH) return { tooLarge: true };
          safeEvent.segs.push({ utf8 });
        }
      }
      events.push(safeEvent);
    }
    const text = JSON.stringify({ events });
    return text.length <= MAX_CUE_BODY_LENGTH ? { text } : { tooLarge: true };
  }

  function waitForBody(transaction: CueTransaction): Promise<CueBodyCapture | null> {
    if (transaction.cancelled || !isCurrentTransaction(transaction)) return Promise.resolve(null);
    return new Promise((resolve) => {
      transaction.resolveBody = (value) => {
        if (!transaction.resolveBody) return;
        transaction.resolveBody = null;
        clearTimeout(transaction.bodyTimer);
        resolve(value);
      };
      transaction.bodyTimer = setTimeout(() => transaction.resolveBody?.(null), BODY_TIMEOUT_MS);
    });
  }

  async function waitForSelection(transaction: CueTransaction, expected: YouTubeExpectedSelection, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isCurrentTransaction(transaction)) return false;
      const current = selection.readSelection(transaction.player);
      if ("off" in expected && expected.off && current?.off) return true;
      if (current?.identity && selection.sameSelectionIdentity(current.identity, expected)) return true;
      if (current?.identity) { transaction.userChanged = true; return false; }
      await wait(POLL_MS);
    }
    return selection.selectionMatches(transaction.player, expected);
  }

  async function restoreSelection(transaction: CueTransaction): Promise<boolean> {
    if (!isRestorableContext(transaction) || !isOwnedSelection(transaction) || !transaction.restore) return false;
    const { restore, player } = transaction;
    transaction.restoring = true;
    transaction.intermediateOff = true;
    try { player?.setOption?.("captions", "track", restore.off ? {} : restore.entry); } catch { return false; }
    const deadline = Date.now() + RESTORE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!isRestorableContext(transaction)) return false;
      if (selection.selectionMatches(player, restore.expected)) { transaction.intermediateOff = false; return true; }
      const current = selection.readSelection(player);
      if (transaction.userChanged || (current?.identity && !selection.sameSelectionIdentity(current.identity, transaction.target))) return false;
      await wait(POLL_MS);
    }
    return selection.selectionMatches(player, restore.expected);
  }

  function wait(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
  function isCurrentRoute(videoId: string): boolean { return currentPageVideoId() === videoId; }

  function isCurrentTransaction(transaction: CueTransaction): boolean {
    return activeCueRead === transaction && !transaction.cancelled && isCurrentRoute(transaction.videoId) &&
      routeEpoch === transaction.routeEpoch && currentPlayer() === transaction.player &&
      isUsableResponse(currentPlayerResponse(), transaction.videoId);
  }

  function isRestorableContext(transaction: CueTransaction): boolean {
    return activeCueRead === transaction && isCurrentRoute(transaction.videoId) &&
      routeEpoch === transaction.routeEpoch && currentPlayer() === transaction.player &&
      isUsableResponse(currentPlayerResponse(), transaction.videoId);
  }

  function isOriginalSelection(transaction: CueTransaction, current: YouTubeReadSelectionResult | null = selection.readSelection(transaction.player)): boolean {
    const restore = transaction.restore;
    if (!restore) return false;
    return restore.off ? current?.off === true : Boolean(current?.identity && selection.sameSelectionIdentity(current.identity, restore.expected));
  }

  /** 只认领当前目标与 setter 中间 Off；事务前快照只在恢复阶段属于自有选择。 */
  function isOwnedSelection(transaction: CueTransaction): boolean {
    if (transaction.userChanged) return false;
    const current = selection.readSelection(transaction.player);
    if (current?.identity && transaction.target && selection.sameSelectionIdentity(current.identity, transaction.target)) return true;
    if (transaction.intermediateOff && current?.off === true) return true;
    return transaction.restoring && isOriginalSelection(transaction, current);
  }

  function publishCueResult(request: CueBodyRequest, status: string, body: CueBodyCapture | null = null, identity: YouTubeCaptionIdentity | null = null): void {
    const safeIdentity = identity ?? selection.sanitizeIdentity(request.identity);
    const payload = {
      requestId: request.requestId, videoId: request.videoId, status,
      ...(safeIdentity ? { identity: safeIdentity } : {}),
      ...(status === "ok" && body?.text ? { text: body.text, contentType: "application/json" } : {})
    };
    win.postMessage({ source: SOURCE, type: "youtube-caption-body", payload }, win.location.origin);
  }

  function isUsableResponse(response: unknown, videoId: string): response is YouTubePlayerResponse {
    const record = asRecord(response);
    return Boolean(videoId && asRecord(record?.videoDetails)?.videoId === videoId && asRecord(record?.playabilityStatus)?.status === "OK");
  }

  function embedVideoId(): string {
    if (!["https://www.youtube.com", "https://www.youtube-nocookie.com"].includes(win.location.origin) ||
        new URLSearchParams(win.location.search).has("v")) return "";
    const id = /^\/embed\/([A-Za-z0-9_-]{6,64})\/?$/.exec(win.location.pathname)?.[1] ?? "";
    return id === "videoseries" || id === "live_stream" ? "" : id;
  }

  function allowedCaptionOrigin(url: URL): boolean {
    return url.origin === win.location.origin || (Boolean(embedVideoId()) && url.origin === "https://www.youtube.com");
  }

  function hasUrlCredentials(url: URL): boolean {
    return Boolean(url.username || url.password); // ggignore
  }

  function isSafeTimedtextUrl(url: URL): boolean {
    return url.protocol === "https:" &&
      allowedCaptionOrigin(url) &&
      !hasUrlCredentials(url) &&
      !url.port &&
      url.pathname === "/api/timedtext";
  }

  function currentPageVideoId(): string {
    const embed = embedVideoId();
    if (embed) return embed;
    if (win.location.hostname !== "www.youtube.com") return "";
    if (/^\/watch\/?$/.test(win.location.pathname)) {
      const values = new URLSearchParams(win.location.search).getAll("v");
      return values.length === 1 && VIDEO_ID_PATTERN.test(values[0]) ? values[0] : "";
    }
    const liveId = /^\/live\/([A-Za-z0-9_-]{6,64})\/?$/.exec(win.location.pathname)?.[1] ?? "";
    return liveId && VIDEO_ID_PATTERN.test(liveId) ? liveId : "";
  }

  function sanitizeTrack(rawTrack: unknown, videoId: string): SanitizedCaptionTrack | null {
    const track = asRecord(rawTrack);
    if (!track) return null;
    const languageCode = boundedString(track.languageCode, 32);
    const vssId = boundedString(track.vssId, 120);
    const name = captionTrackName(track.name);
    const baseUrl = safeCaptionUrl(track.baseUrl, videoId);
    if (!languageCode || !/^[\w-]{2,32}$/.test(languageCode) || !baseUrl) return null;
    return {
      languageCode, name: name || languageCode,
      ...(track.kind === "asr" ? { kind: "asr" as const } : {}),
      ...(vssId ? { vssId } : {}),
      ...(typeof track.isTranslatable === "boolean" ? { isTranslatable: track.isTranslatable } : {})
    };
  }

  function captionTrackName(value: unknown): string {
    const record = asRecord(value);
    if (!record) return "";
    if (typeof record.simpleText === "string") return boundedString(record.simpleText, 160);
    if (!Array.isArray(record.runs)) return "";
    return boundedString(
      record.runs.slice(0, 16).map((run) => {
        const text = asRecord(run)?.text;
        return typeof text === "string" ? text : "";
      }).join(""),
      160
    );
  }

  function safeCaptionUrl(value: unknown, videoId: string): string {
    if (typeof value !== "string" || value.length > MAX_URL_LENGTH) return "";
    try {
      const url = new URL(value, win.location.origin);
      const videos = url.searchParams.getAll("v");
      if (!isSafeTimedtextUrl(url) || videos.length !== 1 || videos[0] !== videoId) return "";
      return url.href;
    } catch { return ""; }
  }

  function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  }
  function boundedString(value: unknown, maximum: number): string {
    return typeof value === "string" ? value.trim().slice(0, maximum) : "";
  }
  function exactString(value: unknown, maximum: number): string | null {
    return typeof value === "string" && value.length <= maximum && value === value.trim() ? value : null;
  }
}
