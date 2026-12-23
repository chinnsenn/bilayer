
import * as sharedSiteRegistry from "../siteRegistry";
import { createBilibiliPageBridge } from "./bilibiliPageBridge";
import { createBilibiliPlayer } from "./bilibiliPlayer";
import { createDeferred } from "./deferred";
import {
  asObject,
  normalizeCuesForTrack,
  normalizePublicTrack,
  normalizeReadDiagnostic,
  parseBilibiliCues,
  readDiagnosticForCues,
  safeHttpStatus
} from "./bilibiliTracks";
import type { BilibiliNativeEventState, BilibiliRuntime } from "./bilibiliPageBridge";
import type { ReadDiagnostic, SiteAdapter, SiteTrackReport, SubtitleResponse } from "./siteAdapter";
import type { Cue, MediaContext, NativeSelectionEvent, Track } from "../runtimeTypes";
import type { SubtitleParseError } from "./types";

interface SiteRegistryModule {
  siteForUrl?(url: unknown, options?: { includePlanned?: boolean }): MediaContext | null;
}

/** 后台已核验的媒体身份；只在 contextKey 未变时生效。 */
interface VerifiedContext {
  contextKey: string;
  mediaId: string;
  watchId: string;
  cid: number;
}

/** 后台轨道响应：除 ok/contextKey 外全部按 unknown 校验后再用。 */
interface BilibiliContextResponse {
  ok?: boolean;
  contextKey?: string;
  mediaId?: string;
  watchId?: string;
  cid?: number;
  page?: unknown;
  tracks?: unknown;
  tracksUnread?: boolean;
  availability?: string;
  readDiagnostic?: unknown;
}

export interface BilibiliAdapterOptions {
  runtime?: BilibiliRuntime;
  registry?: SiteRegistryModule;
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
}

export type { BilibiliNativeEventState };

/** Bilibili adapter 表面：SiteAdapter L1 判别分支 + 站点私有生命周期。 */
export type BilibiliAdapter = Extract<SiteAdapter, { capabilities: "L1" }> & {
  routeContext(url?: string): MediaContext | null;
  clearPlayerContext(options?: { routeTransition?: boolean; preserveContextKey?: string }): void;
  /** 只读：主世界桥最近一次报告的原生事件绑定状态（不等同于选择可用性）。 */
  nativeEventState(): BilibiliNativeEventState;
};

function createBilibiliAdapter({
  runtime = (globalThis.browser ?? globalThis.chrome) as BilibiliRuntime | undefined,
  registry = sharedSiteRegistry,
  pageWindow = window,
  pageDocument = document
}: BilibiliAdapterOptions = {}): BilibiliAdapter {
  const subscribers = new Set<(report: SiteTrackReport) => void>();
  const pendingLoads = new Map<string, () => void>();

  let verifiedContext: VerifiedContext | null = null;
  let disabled = false;
  let requestInFlight = false;
  let requestContextKey = "";
  let requestGeneration = 0;
  let forceRefreshPending = false;
  let lastRequestAt = 0;
  let lastFingerprint = "";
  let nextRequestId = 1;
  let currentTracks: Track[] = [];
  let observedContextKey = routeContext()?.contextKey ?? "";

  function routeContext(url: string = pageWindow.location.href): MediaContext | null {
    if (disabled) return null;
    const route = registry?.siteForUrl?.(url);
    return route?.siteId === "bilibili" && route.active && route.isPlaybackPage ? route : null;
  }

  const player = createBilibiliPlayer({
    pageWindow,
    pageDocument,
    routeContext,
    getTracks: () => currentTracks
  });

  const bridge = createBilibiliPageBridge({
    runtime,
    pageWindow,
    pageDocument,
    isDisabled: () => disabled,
    routeContext,
    getVerifiedContext: () => verifiedContext,
    onPlayerObserved: () => { requestTracks({ force: true }); },
    onNativeSubtitleChange: (observationId) => { player.selection.notifyNativeChange(observationId); }
  });

  // ---- 轨道读取 ----

  function mediaContext(url: string = pageWindow.location.href): MediaContext | null {
    const route = routeContext(url);
    const contextKey = route?.contextKey ?? "";
    if (contextKey !== observedContextKey) {
      observedContextKey = contextKey;
      // 公共层只有获得 mediaId 才启动会话重查；先用现有路由观察唤醒新P，避免互相等待。
      if (route && requestContextKey !== contextKey) requestTracks({ force: true });
    }
    if (!route) return null;
    const verified = verifiedContext?.contextKey === route.contextKey ? verifiedContext : null;
    return {
      ...route,
      mediaId: verified?.mediaId ?? "",
      watchId: verified?.watchId ?? route.watchId
    };
  }

  function getWorkTitle(): string {
    const context = mediaContext();
    if (!context?.mediaId || verifiedContext?.contextKey !== context.contextKey) return "";
    const canonical = pageDocument.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
      ?? pageDocument.querySelector('meta[property="og:url"]')?.getAttribute("content");
    const metadata = canonical ? registry.siteForUrl?.(canonical) : null;
    if (metadata?.siteId !== "bilibili" || metadata.watchId !== context.watchId) return "";
    return (pageDocument.querySelector("h1.video-title")?.textContent ?? "").trim().slice(0, 500);
  }

  function observePageData(subscriber: (report: SiteTrackReport) => void): () => void {
    subscribers.add(subscriber);
    return () => { subscribers.delete(subscriber); };
  }

  function requestTracks({ force = false }: { force?: boolean } = {}): boolean {
    const route = routeContext();
    if (!route || !runtime?.runtime?.sendMessage) return false;
    if (requestInFlight && requestContextKey === route.contextKey) {
      if (force) forceRefreshPending = true;
      return true;
    }
    if (!force && requestContextKey === route.contextKey && Date.now() - lastRequestAt < 12000) return false;
    if (requestContextKey !== route.contextKey) forceRefreshPending = false;

    requestInFlight = true;
    requestContextKey = route.contextKey;
    lastRequestAt = Date.now();
    const generation = ++requestGeneration;
    const receiveContext = (rawResponse: unknown): void => {
      const response = asObject(rawResponse) as BilibiliContextResponse | null;
      if (generation !== requestGeneration) return;
      requestInFlight = false;
      const repeatForcedRequest = forceRefreshPending;
      forceRefreshPending = false;
      const readDiagnostic = diagnosticFromBackground(response, route.contextKey);
      if (runtime?.runtime?.lastError || !response?.ok || response.contextKey !== route.contextKey ||
          routeContext()?.contextKey !== route.contextKey) {
        const previous = verifiedContext?.contextKey === route.contextKey ? verifiedContext : null;
        publish({
          contextKey: route.contextKey,
          mediaId: previous?.mediaId ?? "",
          watchId: previous?.watchId ?? route.watchId,
          tracks: [],
          tracksUnread: true,
          tracksComplete: true,
          playerApi: true,
          readDiagnostic
        }, force);
        if (repeatForcedRequest && routeContext()?.contextKey === route.contextKey) requestTracks({ force: true });
        return;
      }

      const tracks = Array.isArray(response.tracks) ? response.tracks.map(normalizePublicTrack).filter(isTrack) : [];
      const previousMediaId = verifiedContext?.contextKey === route.contextKey ? verifiedContext.mediaId : "";
      const cid = Number(response.cid);
      const mediaId = typeof response.mediaId === "string" ? response.mediaId : "";
      const watchId = typeof response.watchId === "string" ? response.watchId : route.watchId;
      verifiedContext = {
        contextKey: typeof response.contextKey === "string" ? response.contextKey : route.contextKey,
        mediaId,
        watchId,
        cid: Number.isSafeInteger(cid) && cid > 0 ? cid : 0
      };
      publish({
        contextKey: route.contextKey,
        mediaId,
        watchId,
        page: response.page,
        tracks,
        tracksUnread: response.tracksUnread === true || response.availability === "unread",
        tracksComplete: true,
        playerApi: true,
        readDiagnostic,
        contextChanged: Boolean(previousMediaId && previousMediaId !== mediaId)
      }, force);
      if (repeatForcedRequest && routeContext()?.contextKey === route.contextKey) requestTracks({ force: true });
    };
    try {
      runtime.runtime.sendMessage({
        type: "BILAYER_GET_BILIBILI_CONTEXT",
        contextKey: route.contextKey
      }, receiveContext);
    } catch {
      receiveContext(null);
    }
    return true;
  }

  /**
   * 后台已经给出阶段/原因；只有「player 阶段 request_failed」可以按页面侧证据细化。
   * 细化仍落在同一白名单内，绝不把具体原因泛化回 request_failed。
   */
  function diagnosticFromBackground(response: BilibiliContextResponse | null, contextKey: string): ReadDiagnostic | null {
    const normalized = normalizeReadDiagnostic(response?.readDiagnostic)
      ?? (!response?.ok ? { stage: "background", reason: "request_failed" } : null);
    if (!normalized || normalized.stage !== "player" || normalized.reason !== "request_failed") return normalized;
    const failure = bridge.getLastPageFailure();
    if (!failure || failure.contextKey !== contextKey || failure.reason === "page_changed") return normalized;
    return { ...normalized, reason: failure.reason };
  }

  function publish(report: SiteTrackReport, force = false): void {
    const tracks = report.tracks ?? [];
    currentTracks = tracks;
    const fingerprint = JSON.stringify([
      report.contextKey,
      report.mediaId ?? "",
      report.tracksUnread === true,
      report.readDiagnostic ?? null,
      tracks.map(({ key, label, language, type, origin }) => [key, label, language, type, origin])
    ]);
    if (!force && fingerprint === lastFingerprint && report.contextChanged !== true) return;
    lastFingerprint = fingerprint;
    player.rebindForReport(report.contextKey === routeContext()?.contextKey);
    for (const subscriber of subscribers) subscriber(report);
  }

  function isTrack(track: Track | null): track is Track {
    return track !== null;
  }

  // ---- 正文读取与解析 ----

  function loadTrack(track: Track, { signal }: { signal?: AbortSignal } = {}): Promise<SubtitleResponse> {
    const context = mediaContext();
    if (!context?.mediaId || !track?.key || typeof runtime?.runtime?.sendMessage !== "function") {
      const failure: SubtitleParseError = new Error("context_mismatch");
      failure.readDiagnostic = { stage: "context", reason: "page_changed" };
      return Promise.reject(failure);
    }
    const requestId = "bilibili-subtitle-" + nextRequestId++;
    const { promise, resolve, reject } = createDeferred<SubtitleResponse>();
    const finish = (error: Error | null, response?: Record<string, unknown> | null): void => {
      if (!pendingLoads.has(requestId)) return;
      pendingLoads.delete(requestId);
      signal?.removeEventListener("abort", abort);
      if (error) { reject(error); return; }
      if (!response?.ok) {
        const failure: SubtitleParseError = new Error(
          typeof response?.error === "string" ? response.error : "subtitle_unavailable");
        failure.readDiagnostic = normalizeReadDiagnostic(response?.readDiagnostic) ?? undefined;
        reject(failure);
        return;
      }
      resolve({
        text: typeof response.text === "string" ? response.text : "",
        contentType: typeof response.contentType === "string" ? response.contentType : "",
        status: safeHttpStatus(response.status)
      });
    };
    const abort = (): void => finish(abortError());
    pendingLoads.set(requestId, abort);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return promise; }
    try {
      runtime.runtime.sendMessage({
        type: "BILAYER_FETCH_BILIBILI_SUBTITLE",
        requestId,
        contextKey: context.contextKey,
        mediaId: context.mediaId,
        trackKey: track.key
      }, (rawResponse) => {
        if (runtime?.runtime?.lastError) {
          const failure: SubtitleParseError = new Error("subtitle_unavailable");
          failure.readDiagnostic = { stage: "subtitle", reason: "request_failed" };
          finish(failure);
        } else finish(null, asObject(rawResponse));
      });
    } catch {
      const failure: SubtitleParseError = new Error("subtitle_unavailable");
      failure.readDiagnostic = { stage: "subtitle", reason: "request_failed" };
      finish(failure);
    }
    return promise;
  }

  /** 人工轨保留宿主 cue 边界；asr 轨经共享 normalizeAsrCues 整理后交付。 */
  function normalizeSubtitleResponse(response: SubtitleResponse, track?: Track): Cue[] {
    return normalizeCuesForTrack(parseBilibiliCues(String(response?.text ?? "")), track);
  }

  function subtitleReadDiagnostic(response: SubtitleResponse, cues: Cue[]): ReadDiagnostic | null {
    if (Array.isArray(cues) && cues.length > 0) return null;
    return readDiagnosticForCues(String(response?.text ?? ""), safeHttpStatus(response?.status));
  }

  // ---- 生命周期 ----

  function clearPlayerContext(
    { routeTransition = false, preserveContextKey = "" }:
      { routeTransition?: boolean; preserveContextKey?: string } = {}
  ): void {
    requestGeneration++;
    requestInFlight = false;
    forceRefreshPending = false;
    requestContextKey = "";
    lastRequestAt = 0;
    lastFingerprint = "";
    // 读轨报告可能先于 route tick 进入新会话；不能把这份已核验的新身份当旧片清掉。
    const preserveVerifiedContext = routeTransition && verifiedContext?.contextKey === preserveContextKey &&
      routeContext()?.contextKey === preserveContextKey;
    if (!preserveVerifiedContext) {
      verifiedContext = null;
      player.selection.resetForContext();
    }
    bridge.clearContext({ routeTransition, preserveContextKey });
  }

  function dispose(): void {
    if (disabled) return;
    disabled = true;
    clearPlayerContext();
    player.dispose();
    bridge.dispose();
    subscribers.clear();
    for (const abort of pendingLoads.values()) abort();
    pendingLoads.clear();
  }

  function abortError(): Error {
    try { return new DOMException("The operation was aborted", "AbortError"); }
    catch { const error = new Error("The operation was aborted"); error.name = "AbortError"; return error; }
  }

  bridge.start();

  return Object.freeze({
    siteId: "bilibili",
    capabilities: "L1" as const,
    mediaContext,
    getWorkTitle,
    routeContext,
    injectBridge: bridge.injectBridge,
    observePageData,
    requestTracks,
    findVideo: player.findVideo,
    observeVideos: player.observeVideos,
    bindPlayback: player.bindPlayback,
    setNativeSubtitlesHidden: player.setNativeSubtitlesHidden,
    geometry: player.geometry,
    controls: player.controls,
    nativeSelection: Object.freeze({
      read: () => player.selection.read(),
      select: (trackKey: string, options: { signal: AbortSignal }) => player.selection.select(trackKey, options),
      observe: (listener: (event: NativeSelectionEvent) => void) => player.selection.observe(listener)
    }),
    getFullscreenTargetPredicate: () => player.isSupportedFullscreenTarget,
    loadTrack,
    normalizeSubtitleResponse,
    subtitleReadDiagnostic,
    clearPlayerContext,
    nativeEventState: bridge.nativeEventState,
    dispose
  }) as BilibiliAdapter;
}

export { createBilibiliAdapter };
