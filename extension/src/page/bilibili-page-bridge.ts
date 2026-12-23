import { bilibiliPlaybackPath } from "../siteRegistry";

interface BilibiliNativePlayer {
  on?(eventType: string | number, listener: () => void): void;
  off?(eventType: string | number, listener: () => void): void;
}
interface BilibiliWindow extends Window {
  __BilayerBilibiliBridgeInstalled?: boolean;
  XMLHttpRequest?: typeof XMLHttpRequest;
  player?: BilibiliNativePlayer | null;
  nano?: { EventType?: Record<string, unknown> } | null;
}
interface BilibiliRoute { videoId: string; videoKind: "bvid" | "aid"; contextKey: string }
interface BilibiliObservedRequest {
  videoId: string; videoKind: "bvid" | "aid"; cid: number;
  requestedAid: number; requestedBvid: string; generation: number; sequence: number;
}
interface BilibiliSanitizedTrack {
  id?: number; id_str?: string; lan: string; lan_doc: string;
  type?: number | string; ai_type?: number | string; ai_status?: number;
  is_lock?: boolean; subtitle_url: string;
}
interface BilibiliSanitizedPlayer {
  bvid: string; aid: number; cid: number; needLogin: boolean | null;
  subtitles: BilibiliSanitizedTrack[] | null; reportedTrackCount: number | null; trackListComplete: boolean;
}
type BilibiliObservedResult =
  | { ok: true; status: number; apiCode: number; player?: BilibiliSanitizedPlayer }
  | { ok: false; reason: string; status: number | null };
interface BilibiliObservedEntry { result: BilibiliObservedResult; videoId: string; sequence: number }
interface BilibiliPendingRead {
  requestId: string; contextKey: string; videoId: string; cid: number;
  generation: number; timer: ReturnType<typeof setTimeout> | undefined;
}
interface BilibiliNativeEventHandle { player: BilibiliNativePlayer; eventType: string | number }

export function installBilibiliPageBridge(): void {
  const SOURCE = "bilayer-bridge";
  const API_ORIGIN = "https://api.bilibili.com";
  const PLAYER_PATH = "/x/player/wbi/v2";
  const SUBTITLE_HOST = "aisubtitle.hdslb.com";
  const READ_TIMEOUT_MS = 7500;
  const MAX_RESPONSE_BYTES = 2_000_000;
  const MAX_TRACKS = 128;
  const MAX_OBSERVED_RESPONSES = 16;
  const MAX_PENDING_READS = 16;
  const READ_TIMEOUT_REASON = "native_unobserved";
  const REQUEST_ID_PATTERN = /^[\w-]{8,96}$/;
  const SUBTITLE_CHANGE_EVENT = "Player_Subtitle_Change";
  const VIDEO_ID_PATTERN = /^(BV[0-9A-Za-z]{10}|av[1-9][0-9]{0,15})$/;
  const win = window as BilibiliWindow;

  if (win.__BilayerBilibiliBridgeInstalled) return;
  win.__BilayerBilibiliBridgeInstalled = true;

  const observedPlayers = new Map<string, BilibiliObservedEntry>();
  const pendingReads = new Map<string, BilibiliPendingRead>();
  const xhrRequests = new WeakMap<XMLHttpRequest, BilibiliObservedRequest>();
  let activeContextKey = currentRoute()?.contextKey ?? "";
  let activeVideoId = currentRoute()?.videoId ?? "";
  let videoGeneration = 0;
  let routeGeneration = 0;
  let observationSequence = 0;
  let requestSequence = 0;
  let nativeEventHandle: BilibiliNativeEventHandle | null = null;
  let nativeEventUnavailable = false;

  win.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== win || event.origin !== win.location.origin) return;
    const data = asRecord(event.data);
    if (!data || data.source !== SOURCE) return;
    if (data.type === "read-bilibili-player-v2") readObservedPlayer(data);
    else if (data.type === "clear-bilibili-player-observations") clearObservations(data);
  });

  observeFetch();
  observeXhr();

  function readObservedPlayer(request: Record<string, unknown>): void {
    const requestId = typeof request.requestId === "string" && REQUEST_ID_PATTERN.test(request.requestId) ? request.requestId : "";
    const route = synchronizeRoute();
    const cid = Number(request.cid);
    if (!requestId || !route || route.contextKey !== request.contextKey || !Number.isSafeInteger(cid) || cid < 1) {
      if (requestId) publish({ requestId, contextKey: route?.contextKey ?? "", ok: false, reason: "page_changed" });
      return;
    }

    const cached = observedPlayers.get(snapshotKey(route.videoId, cid));
    if (cached) { publish({ requestId, contextKey: route.contextKey, ...cached.result }); return; }
    if (pendingReads.size >= MAX_PENDING_READS) {
      publish({ requestId, contextKey: route.contextKey, ok: false, reason: "request_failed", status: null });
      return;
    }
    const existing = pendingReads.get(requestId);
    if (existing) finishPending(existing, { ok: false, reason: "request_failed", status: null });

    const pending: BilibiliPendingRead = {
      requestId, contextKey: route.contextKey, videoId: route.videoId, cid, generation: routeGeneration, timer: undefined
    };
    pending.timer = setTimeout(() => finishPending(pending, { ok: false, reason: READ_TIMEOUT_REASON, status: null }), READ_TIMEOUT_MS);
    pendingReads.set(requestId, pending);
  }

  function finishPending(pending: BilibiliPendingRead, result: BilibiliObservedResult): void {
    if (pendingReads.get(pending.requestId) !== pending) return;
    pendingReads.delete(pending.requestId);
    clearTimeout(pending.timer);
    publish({ requestId: pending.requestId, contextKey: pending.contextKey, ...result });
  }

  function observeFetch(): void {
    const originalFetch = win.fetch;
    if (typeof originalFetch !== "function") return;
    win.fetch = function bilayerObservedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = fetchRequestInfo(input, init);
      const result = Reflect.apply(originalFetch, this, arguments) as Promise<Response>;
      if (request) {
        void Promise.resolve(result).then((response) => {
          if (!response?.ok || typeof response.clone !== "function") return;
          const status = safeHttpStatus(response.status);
          if (!isSuccessfulHttpStatus(status)) return;
          let clone: Response;
          try { clone = response.clone(); } catch { return; }
          void readBoundedResponseText(clone).then((text) => {
            if (text === null) return;
            let payload: unknown;
            try { payload = JSON.parse(text); } catch { return; }
            observePlayerResponse(request, payload, status);
          }).catch(() => {});
        }).catch(() => {});
      }
      return result;
    };
  }

  function observeXhr(): void {
    const prototype = win.XMLHttpRequest?.prototype;
    if (!prototype || typeof prototype.open !== "function" || typeof prototype.send !== "function") return;
    const originalOpen = prototype.open;
    const originalSend = prototype.send;

    prototype.open = function bilayerObservedOpen(this: XMLHttpRequest, method: string, url: string | URL): void {
      const request = requestInfo(method, url);
      if (request) xhrRequests.set(this, request);
      else xhrRequests.delete(this);
      Reflect.apply(originalOpen, this, arguments);
    };

    prototype.send = function bilayerObservedSend(this: XMLHttpRequest): void {
      const request = xhrRequests.get(this);
      if (request && typeof this.addEventListener === "function") {
        this.addEventListener("load", () => {
          if (xhrRequests.get(this) !== request) return;
          const status = safeHttpStatus(this.status);
          if (!isSuccessfulHttpStatus(status)) return;
          const payload = readXhrPayload(this);
          if (payload) observePlayerResponse(request, payload, status);
        }, { once: true });
      }
      Reflect.apply(originalSend, this, arguments);
    };
  }

  function fetchRequestInfo(input: unknown, init?: RequestInit): BilibiliObservedRequest | null {
    try {
      const inputRecord = asRecord(input);
      const method = init?.method ?? (typeof inputRecord?.method === "string" ? inputRecord.method : undefined) ?? "GET";
      const value = typeof input === "string" || input instanceof URL ? input : inputRecord?.url;
      return requestInfo(method, value);
    } catch { return null; }
  }

  function requestInfo(method: unknown, value: unknown): BilibiliObservedRequest | null {
    // 廉价前置：非 GET 或 URL 不含 /x/player/wbi/v2 时立刻跳过，不构造 URL 也不触碰响应体。
    if (typeof method !== "string" || (method !== "GET" && method.toUpperCase() !== "GET")) return null;
    const rawUrl = typeof value === "string" ? value : value instanceof URL ? value.href : String(value ?? "");
    if (!rawUrl.includes(PLAYER_PATH)) return null;

    const route = synchronizeRoute();
    if (!route) return null;
    let url: URL;
    try { url = new URL(rawUrl, win.location.href); } catch { return null; }
    if (url.origin !== API_ORIGIN || url.pathname !== PLAYER_PATH || url.username || url.password || url.port) return null;

    const cid = singlePositiveInteger(url.searchParams.getAll("cid"));
    const aid = singlePositiveInteger(url.searchParams.getAll("aid"));
    const bvidValues = url.searchParams.getAll("bvid");
    if (!cid || aid === false || bvidValues.length > 1 || (bvidValues.length === 1 && !VIDEO_ID_PATTERN.test(bvidValues[0]))) return null;
    const requestedBvid = bvidValues[0] ?? "";
    if (requestedBvid && (!requestedBvid.startsWith("BV") || (route.videoKind === "bvid" && requestedBvid !== route.videoId))) return null;
    if (route.videoKind === "aid" && (!aid || aid !== Number(route.videoId.slice(2)))) return null;
    if (route.videoKind === "bvid" && !requestedBvid && !aid) return null;
    return {
      videoId: route.videoId, videoKind: route.videoKind, cid, requestedAid: aid || 0, requestedBvid,
      generation: videoGeneration,
      sequence: (requestSequence = requestSequence >= Number.MAX_SAFE_INTEGER ? 1 : requestSequence + 1)
    };
  }

  function singlePositiveInteger(values: string[]): number | false {
    if (values.length > 1) return false;
    if (!values.length) return 0;
    if (!/^[1-9][0-9]{0,19}$/.test(values[0])) return false;
    const number = Number(values[0]);
    return Number.isSafeInteger(number) && number > 0 ? number : false;
  }

  async function readBoundedResponseText(response: Response): Promise<string | null> {
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_RESPONSE_BYTES) { void reader.cancel().catch(() => {}); return null; }
          chunks.push(value);
        }
      } finally {
        try { reader.releaseLock(); } catch { /* 忽略已释放的 reader 锁。 */ }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      try { return new TextDecoder().decode(bytes); } catch { return null; }
    }
    try {
      const text = await response.text();
      return new TextEncoder().encode(text).length <= MAX_RESPONSE_BYTES ? text : null;
    } catch { return null; }
  }

  function readXhrPayload(xhr: XMLHttpRequest): Record<string, unknown> | null {
    try {
      const type = xhr.responseType;
      if (type === "json") return asRecord(xhr.response);
      if (type !== "" && type !== "text") return null;
      const text = xhr.responseText;
      if (typeof text !== "string" || text.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) return null;
      return asRecord(JSON.parse(text));
    } catch { return null; }
  }

  function observePlayerResponse(request: BilibiliObservedRequest, rawPayload: unknown, status: number): void {
    const route = synchronizeRoute();
    if (!route || route.videoId !== request.videoId || request.generation !== videoGeneration || !isSuccessfulHttpStatus(status)) return;
    const key = snapshotKey(request.videoId, request.cid);
    const accepted = observedPlayers.get(key);
    if (accepted && request.sequence < accepted.sequence) return;
    const payload = asRecord(rawPayload);
    const apiCode = typeof payload?.code === "number" && Number.isSafeInteger(payload.code) ? payload.code : null;
    if (apiCode === null) return;
    let observed: BilibiliObservedResult;
    if (apiCode !== 0) {
      observed = { ok: true, status, apiCode };
    } else {
      const player = sanitizePlayer(payload?.data);
      if (!player || player.cid !== request.cid ||
          (request.videoKind === "bvid" && player.bvid !== request.videoId) ||
          (request.requestedBvid && player.bvid !== request.requestedBvid) ||
          (request.requestedAid && player.aid !== request.requestedAid)) return;
      observed = { ok: true, status, apiCode, player };
    }
    bindNativeSubtitleEvents();

    observedPlayers.delete(key);
    observedPlayers.set(key, { result: observed, videoId: request.videoId, sequence: request.sequence });
    while (observedPlayers.size > MAX_OBSERVED_RESPONSES) {
      const oldest = observedPlayers.keys().next().value;
      if (oldest !== undefined) observedPlayers.delete(oldest);
    }
    for (const pending of [...pendingReads.values()]) {
      if (pending.videoId === request.videoId && pending.cid === request.cid && pending.generation === routeGeneration) {
        finishPending(pending, observed);
      }
    }
    observationSequence = observationSequence >= Number.MAX_SAFE_INTEGER ? 1 : observationSequence + 1;
    win.postMessage({
      source: SOURCE, type: "bilibili-player-v2-observed",
      videoId: request.videoId, cid: request.cid, observationId: observationSequence
    }, win.location.origin);
  }

  /** 原生 Player_Subtitle_Change：事件载荷不含轨道，只通知隔离侧回读主字幕 DOM。 */
  function bindNativeSubtitleEvents(): void {
    if (nativeEventHandle) return;
    const player = win.player;
    const eventType = win.nano?.EventType?.[SUBTITLE_CHANGE_EVENT];
    if (typeof player?.on !== "function" || (typeof eventType !== "string" && typeof eventType !== "number")) {
      nativeEventUnavailable = true;
      publishNativeSubtitleEventState();
      return;
    }
    try { player.on(eventType, publishNativeSubtitleChange); } catch {
      nativeEventUnavailable = true;
      publishNativeSubtitleEventState();
      return;
    }
    nativeEventHandle = { player, eventType };
    nativeEventUnavailable = false;
    publishNativeSubtitleEventState();
  }

  function unbindNativeSubtitleEvents(): void {
    const handle = nativeEventHandle;
    nativeEventHandle = null;
    if (!handle) return;
    try { handle.player.off?.(handle.eventType, publishNativeSubtitleChange); } catch { /* 忽略已销毁播放器的解绑异常。 */ }
  }

  function resetNativeSubtitleEvents(): void {
    unbindNativeSubtitleEvents();
    nativeEventUnavailable = false;
    publishNativeSubtitleEventState();
  }

  function publishNativeSubtitleEventState(): void {
    win.postMessage({
      source: SOURCE, type: "bilibili-native-subtitle-event-state",
      bound: nativeEventHandle !== null, unavailable: nativeEventUnavailable
    }, win.location.origin);
  }

  function publishNativeSubtitleChange(): void {
    const route = synchronizeRoute();
    if (!route) return;
    observationSequence = observationSequence >= Number.MAX_SAFE_INTEGER ? 1 : observationSequence + 1;
    win.postMessage({
      source: SOURCE, type: "bilibili-native-subtitle-change",
      contextKey: route.contextKey, observationId: observationSequence
    }, win.location.origin);
  }

  function sanitizePlayer(rawData: unknown): BilibiliSanitizedPlayer | null {
    const data = asRecord(rawData);
    if (!data) return null;
    const view = asRecord(data.view) ?? data;
    const bvid = boundedString(view.bvid ?? data.bvid, 32);
    const aid = Number(view.aid ?? data.aid);
    const cid = Number(data.cid ?? view.cid);
    if (!VIDEO_ID_PATTERN.test(bvid) || !bvid.startsWith("BV") || !Number.isSafeInteger(aid) || aid < 1 || !Number.isSafeInteger(cid) || cid < 1) {
      return null;
    }
    const subtitle = asRecord(data.subtitle);
    const sourceTracks = subtitle && Array.isArray(subtitle.subtitles) ? subtitle.subtitles : null;
    const subtitles = sourceTracks?.slice(0, MAX_TRACKS).flatMap((track) => {
      const safe = sanitizeTrack(track);
      return safe ? [safe] : [];
    }) ?? null;
    return {
      bvid, aid, cid,
      needLogin: typeof data.need_login_subtitle === "boolean" ? data.need_login_subtitle : null,
      subtitles,
      reportedTrackCount: sourceTracks?.length ?? null,
      trackListComplete: sourceTracks !== null && sourceTracks.length <= MAX_TRACKS
    };
  }

  function sanitizeTrack(rawTrack: unknown): BilibiliSanitizedTrack | null {
    const track = asRecord(rawTrack);
    if (!track) return null;
    const language = boundedString(track.lan, 32);
    const id = normalizeId(track.id_str) || normalizeId(track.id);
    const name = boundedString(track.lan_doc, 160);
    const subtitleUrl = safeSubtitleUrl(track.subtitle_url) || safeSubtitleUrl(track.subtitle_url_v2);
    if (!id || !/^[\w-]{1,32}$/.test(language) || !subtitleUrl) return null;
    const type = safeScalar(track.type);
    const aiType = safeScalar(track.ai_type);
    return {
      ...(typeof track.id === "number" && Number.isSafeInteger(track.id) && track.id > 0 ? { id: track.id } : {}),
      ...(typeof track.id_str === "string" && /^[\w.-]{1,80}$/.test(track.id_str) ? { id_str: track.id_str } : {}),
      lan: language, lan_doc: name,
      ...(type !== null ? { type } : {}),
      ...(aiType !== null ? { ai_type: aiType } : {}),
      ...(typeof track.ai_status === "number" && Number.isSafeInteger(track.ai_status) ? { ai_status: track.ai_status } : {}),
      ...(typeof track.is_lock === "boolean" ? { is_lock: track.is_lock } : {}),
      subtitle_url: subtitleUrl
    };
  }

  function safeSubtitleUrl(value: unknown): string {
    if (typeof value !== "string" || value.length > 8192) return "";
    try {
      const url = new URL(value, `https://${SUBTITLE_HOST}/`);
      return url.protocol === "https:" && url.hostname === SUBTITLE_HOST && !url.username && !url.password && !url.port ? url.href : "";
    } catch { return ""; }
  }

  function currentRoute(): BilibiliRoute | null {
    let url: URL;
    try {
      if (win.top !== win) return null;
      url = new URL(win.location.href);
    } catch { return null; }
    if (url.protocol !== "https:" || !["bilibili.com", "www.bilibili.com"].includes(url.hostname) || url.username || url.password || url.port) {
      return null;
    }
    const match = url.pathname.match(bilibiliPlaybackPath);
    if (!match) return null;
    const pages = url.searchParams.getAll("p");
    if (pages.length > 1 || (pages.length === 1 && !/^[1-9][0-9]{0,5}$/.test(pages[0]))) return null;
    const page = pages.length ? Number(pages[0]) : 1;
    if (!Number.isSafeInteger(page) || page < 1) return null;
    const videoId = match[1];
    return { videoId, videoKind: videoId.startsWith("BV") ? "bvid" : "aid", contextKey: `bilibili:${videoId}:p:${page}` };
  }

  function synchronizeRoute(): BilibiliRoute | null {
    const route = currentRoute();
    const contextKey = route?.contextKey ?? "";
    const videoId = route?.videoId ?? "";
    if (videoId !== activeVideoId) {
      videoGeneration = nextGeneration(videoGeneration);
      activeVideoId = videoId;
      observedPlayers.clear();
    }
    if (contextKey !== activeContextKey) {
      routeGeneration = nextGeneration(routeGeneration);
      activeContextKey = contextKey;
      resetNativeSubtitleEvents();
      retainRouteReads(contextKey);
    }
    return route;
  }

  function clearObservations(request: Record<string, unknown> = {}): void {
    const route = synchronizeRoute();
    const preserveContextKey = request.routeTransition === true &&
      typeof request.preserveContextKey === "string" && request.preserveContextKey === route?.contextKey ? route.contextKey : "";
    if (preserveContextKey) { retainRouteReads(preserveContextKey); return; }
    routeGeneration = nextGeneration(routeGeneration);
    videoGeneration = nextGeneration(videoGeneration);
    observedPlayers.clear();
    resetNativeSubtitleEvents();
    for (const pending of [...pendingReads.values()]) finishPending(pending, { ok: false, reason: "page_changed", status: null });
  }

  function retainRouteReads(contextKey: string): void {
    for (const pending of [...pendingReads.values()]) {
      if (!contextKey || pending.contextKey !== contextKey || pending.generation !== routeGeneration) {
        finishPending(pending, { ok: false, reason: "page_changed", status: null });
      }
    }
  }

  function nextGeneration(value: number): number { return value >= Number.MAX_SAFE_INTEGER ? 1 : value + 1; }
  function snapshotKey(videoId: string, cid: number): string { return `${videoId}|${cid}`; }
  function normalizeId(value: unknown): string {
    if (typeof value === "string") return /^[\w.-]{1,80}$/.test(value) ? value : "";
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : "";
  }
  function safeScalar(value: unknown): number | string | null {
    if (typeof value === "number" && Number.isSafeInteger(value)) return value;
    if (typeof value === "string" && /^[\w.-]{1,32}$/.test(value)) return value;
    return null;
  }
  function boundedString(value: unknown, maximum: number): string { return typeof value === "string" ? value.trim().slice(0, maximum) : ""; }
  function safeHttpStatus(value: unknown): number | null {
    return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
  }
  function isSuccessfulHttpStatus(value: number | null): value is number {
    return value !== null && Number.isInteger(value) && value >= 200 && value < 300;
  }
  function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  }
  function publish(result: Record<string, unknown>): void {
    win.postMessage({ source: SOURCE, type: "bilibili-player-v2-result", ...result }, win.location.origin);
  }
}
