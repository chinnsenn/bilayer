import * as registryModule from "../siteRegistry";
import { injectScript } from "wxt/utils/inject-script";
import { bindFullscreenChange } from "./fullscreenMount";
import { createNetflixDom } from "./netflixDom";
import { createNetflixMenu, type NetflixNativeMenu, type NetflixMenuTrack } from "./netflixNativeMenu";
import { isNativeOffTrack, normalizeNetflixTracks, normalizeTracks, normalizeUrl, object, text, trackId, type NetflixTrack } from "./netflixTracks";
import type { Cue } from "../runtimeTypes";
import type { MediaContext, NativeSelectionEvent, NativeSelectionSnapshot, Track } from "../runtimeTypes";
import type {
  NativeMenuController,
  NativeSelectionResult,
  PlaybackHandlers,
  SiteAdapter,
  SiteTrackReport,
  SubtitleResponse,
  ReadDiagnostic
} from "./siteAdapter";
import type { SubtitleParseError } from "./types";
import type { NetflixWorkMetadata } from "../page/netflix-work-metadata";
import { readNetflixPlotContext } from "../episodePlotContext";

/** 与 bilibiliAdapter 同形的 runtime 表面：真实 content runtime 是回调式，facade 的 Promise 只是附加通道。 */
export interface NetflixAdapterOptions {
  runtime?: {
    runtime?: {
      sendMessage?(message: unknown, callback?: (response?: unknown) => void): void;
      lastError?: { message?: string } | null;
    };
  };
  registry?: { siteForUrl?(url: unknown): MediaContext | null; allowsSubtitleUrl?(pageUrl: string, url: string): boolean };
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
}
export type NetflixAdapter = SiteAdapter & { capabilities: "L2"; nativeMenu: NetflixNativeMenu };
interface BackgroundSubtitleResponse { ok?: unknown; text?: unknown; contentType?: unknown; status?: unknown; url?: unknown; error?: unknown }
interface PendingRequest {
  settle(result: Record<string, unknown>): void;
  cancel(): void;
}
export function createNetflixAdapter({
  runtime,
  registry = registryModule,
  pageWindow: win = window,
  pageDocument: doc = document
}: NetflixAdapterOptions = {}): NetflixAdapter {
  const pending = new Map<string, PendingRequest>();
  const reports = new Set<(report: SiteTrackReport) => void>();
  const selections = new Set<(event: NativeSelectionEvent) => void>();
  const cleanups = new Set<() => void>();
  const tracks = new Map<string, NetflixTrack>();
  const prefix = `bilayer-${Math.random().toString(36).slice(2)}-`;
  let sequence = 0;
  let revision = 0;
  let movieId = "";
  let workMetadata: (NetflixWorkMetadata & { contextKey: string }) | null = null;
  let lastReport: SiteTrackReport | null = null;
  let rawMenuTracks: NetflixMenuTrack[] = [];
  let disposed = false;
  let selectSequence = 0;
  let selection: NativeSelectionSnapshot = unknownSelection();
  const dom = createNetflixDom(win, doc, () => Boolean(mediaContext()?.isPlaybackPage));
  const nativeMenu = createNetflixMenu(win, doc, dom, () => rawMenuTracks);
  let menuController: NativeMenuController | null = null;
  const menuObserve = nativeMenu.observe.bind(nativeMenu);
  nativeMenu.observe = (options) => {
    menuController = menuObserve(options);
    return menuController;
  };

  function mediaContext(url = win.location.href): MediaContext | null {
    if (disposed) return null;
    const context = registry.siteForUrl?.(url);
    if (!context?.active || context.siteId !== "netflix") return null;
    return workMetadata?.contextKey === context.contextKey ? { ...context, ...workMetadata } : context;
  }
  function unknownSelection(): NativeSelectionSnapshot {
    return {
      contextKey: mediaContext()?.contextKey ?? "",
      revision: ++revision,
      state: "unknown",
      trackKey: null,
      audioLanguage: null,
      recommendedTrackKey: null,
      siteLanguage: doc.documentElement?.lang ?? ""
    };
  }
  function post(type: string, data: Record<string, unknown> = {}): void {
    win.postMessage({ source: "bilayer-bridge", type, ...data }, win.location.origin);
  }
  function request(type: string, data: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 12000): Promise<Record<string, unknown>> {
    if (disposed || signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    const requestId = `${prefix}${++sequence}`;
    const contextKey = mediaContext()?.contextKey;
    // Chrome 111 尚无 Promise.withResolvers。
    return new Promise((resolve, reject) => {
      const finish = (result?: Record<string, unknown>, error?: Error) => {
        if (!pending.delete(requestId)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error) reject(error);
        else if (mediaContext()?.contextKey !== contextKey) reject(new Error("context_changed"));
        else resolve(result!);
      };
      const cancel = () => {
        post("cancel-netflix-request", { requestId });
        finish(undefined, new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(() => {
        post("cancel-netflix-request", { requestId });
        finish(undefined, new Error("confirmation_failed"));
      }, timeoutMs);
      pending.set(requestId, { settle: (result) => finish(result), cancel });
      signal?.addEventListener("abort", cancel, { once: true });
      post(type, { ...data, requestId, movieId, path: new URL(win.location.href).pathname });
    });
  }
  function notifySelection(next: NativeSelectionSnapshot, cause: NativeSelectionEvent["cause"]): void {
    selection = next;
    for (const listener of selections) listener({ snapshot: selection, cause });
  }
  function onMessage(event: MessageEvent): void {
    if (disposed || event.source !== win || event.origin !== win.location.origin) return;
    const message = object(event.data);
    if (!message || message.source !== "bilayer-bridge") return;
    if (typeof message.type === "string" && message.type.endsWith("-result")) {
      pending.get(text(message.requestId))?.settle(message);
      return;
    }
    const payload = object(message.payload);
    const context = mediaContext();
    if (!payload || !context?.isPlaybackPage || payload.playerApi !== true || !Array.isArray(payload.tracks)) return;
    const nextMovie = String(payload.movieId ?? "");
    if (nextMovie !== context.watchId) return;
    const work = object(payload.work);
    const netflixId = typeof work?.netflixId === "string" ? work.netflixId : "";
    const netflixKind = work?.netflixKind;
    if (/^\d{1,20}$/.test(netflixId)
      && (netflixKind === "series" && netflixId !== context.watchId || netflixKind === "standalone" && netflixId === context.watchId)) {
      const title = typeof work?.title === "string" ? work.title.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500) : "";
      workMetadata = { contextKey: context.contextKey, netflixId, netflixKind, ...(title ? { title } : {}) };
      for (const field of ["year", "seasonCount", "episodeCount"] as const) {
        const value = work?.[field];
        if (typeof value === "number" && Number.isSafeInteger(value) && value > 0
          && (field !== "year" || value >= 1000 && value <= 9999)) workMetadata[field] = value;
      }
      const language = work?.originalLanguage ?? payload.audioLanguage;
      if (typeof language === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(language)) workMetadata.originalLanguage = language;
      if (Array.isArray(work?.titles)) {
        const titles = work.titles.slice(0, 4).filter((value): value is string => typeof value === "string")
          .map((value) => value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500)).filter(Boolean);
        if (titles.length) workMetadata.titles = [...new Set(titles)];
      }
    }
    const changed = Boolean(movieId && movieId !== nextMovie);
    movieId = nextMovie;
    tracks.clear();
    for (const track of normalizeNetflixTracks(payload.tracks)) tracks.set(track.metadata.key, track);
    rawMenuTracks = payload.tracks.map((raw) => {
      const track = object(raw) ?? {};
      return { isNoneTrack: isNativeOffTrack(track), displayName: text(track.displayName) };
    });
    const active = object(payload.activeTrack);
    const activeId = active ? trackId(active) : "";
    const selected = [...tracks.values()].find((track) => track.trackId === activeId);
    const base = {
      contextKey: context.contextKey,
      revision: ++revision,
      audioLanguage: text(payload.audioLanguage) || null,
      recommendedTrackKey: null,
      siteLanguage: text(payload.siteLanguage)
    };
    let next: NativeSelectionSnapshot;
    if (selected) next = { ...base, state: "selected", trackKey: selected.metadata.key };
    else if (active && isNativeOffTrack(active) && payload.selectionKnown === true) next = { ...base, state: "off", trackKey: null };
    else next = { ...base, state: "unknown", trackKey: null };
    lastReport = {
      tracks: [...tracks.values()].map((track) => track.metadata),
      contextChanged: changed,
      playerApi: true,
      tracksComplete: true,
      playerTrackKey: selected?.metadata.key ?? "",
      contextKey: context.contextKey,
      mediaId: context.mediaId,
      watchId: context.watchId
    };
    const own = payload.cause === "extension" && pending.has(text(payload.operationId));
    notifySelection(next, own ? "extension" : "external");
    for (const listener of reports) listener(lastReport);
    dom.refresh();
  }
  win.addEventListener("message", onMessage);
  function requestTracks(): boolean {
    if (disposed || !mediaContext()?.isPlaybackPage) return false;
    if (selection.contextKey !== mediaContext()?.contextKey) clearPlayerContext();
    dom.refresh();
    post("query-player-tracks");
    return true;
  }
  async function select(key: string, { signal }: { signal: AbortSignal }): Promise<NativeSelectionResult> {
    const own = ++selectSequence;
    if (disposed) return { ok: false, reason: "unavailable" };
    if (signal.aborted) return { ok: false, reason: "aborted" };
    if (selection.contextKey !== mediaContext()?.contextKey) return { ok: false, reason: "context_changed" };
    const track = tracks.get(key);
    if (!track) return { ok: false, reason: "track_unavailable" };
    try {
      const result = await request("select-native-track", { trackId: track.trackId }, signal);
      if (own !== selectSequence) return { ok: false, reason: "superseded" };
      if (result.ok === true && selection.state === "selected" && selection.trackKey === key) return { ok: true };
      const allowed = [
        "unavailable",
        "context_changed",
        "track_unavailable",
        "not_text",
        "aborted",
        "superseded",
        "confirmation_failed"
      ] as const;
      const reason = allowed.find((value) => value === result.reason) ?? "confirmation_failed";
      return { ok: false, reason };
    } catch (error) {
      if (signal.aborted || disposed) return { ok: false, reason: "aborted" };
      if (error instanceof Error && error.message === "context_changed") return { ok: false, reason: "context_changed" };
      return { ok: false, reason: "confirmation_failed" };
    }
  }
  async function loadTrack(track: Track, { signal }: { signal?: AbortSignal } = {}): Promise<SubtitleResponse> {
    try {
      const current = tracks.get(track.key);
      const contextKey = mediaContext()?.contextKey;
      if (!current || selection.contextKey !== contextKey) throw new Error("track_unavailable");
      let url = current.url;
      if (!url) {
        const resolved = await request("resolve-track-url", { trackId: current.trackId }, signal);
        if (resolved.ok !== true) {
          const status = safeHttpStatus(resolved.status);
          throw diagnosticError(text(resolved.reason) || "confirmation_failed", {
            stage: "subtitle",
            reason: status ? "http_error" : "request_failed",
            ...(status ? { httpStatus: status } : {})
          });
        }
        url = normalizeUrl(resolved.url);
      }
      if (!registry.allowsSubtitleUrl?.(win.location.href, url)) throw diagnosticError("Netflix subtitle URL is outside the site allowlist", {
        stage: "subtitle", reason: "subtitle_url_untrusted"
      });
      // 0.8.1 的顺序：后台 allowlist 通道优先，页面桥只在后台不可用或失败时兜底。
      try {
        return await loadViaBackground(url, signal);
      } catch (error) {
        if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
      }
      const result = await request("load-subtitle", { url }, signal);
      if (result.ok !== true) {
        const status = safeHttpStatus(result.status);
        throw diagnosticError(text(result.error) || "Netflix subtitle download failed", {
          stage: "subtitle",
          reason: status ? "http_error" : "request_failed",
          ...(status ? { httpStatus: status } : {})
        });
      }
      return { text: text(result.text), contentType: text(result.contentType), status: safeHttpStatus(result.status) ?? undefined };
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
      if (error && typeof error === "object" && "readDiagnostic" in error) throw error;
      throw diagnosticError(text(error instanceof Error ? error.message : error), { stage: "subtitle", reason: "request_failed" });
    }
  }
  /**
   * 后台字幕通道：真实 runtime 是回调式，Promise 只是 facade 的附加通道，两者都只结算一次。
   * 中止只停止等待，迟到回包不得覆盖后续下载。
   */
  function loadViaBackground(url: string, signal?: AbortSignal): Promise<SubtitleResponse> {
    const sendMessage = runtime?.runtime?.sendMessage;
    if (!sendMessage) return Promise.reject(new Error("background unavailable"));
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    // Chrome 111 尚无 Promise.withResolvers。
    return new Promise<SubtitleResponse>((resolve, reject) => {
      let settled = false;
      const finish = (error: Error | null, response?: BackgroundSubtitleResponse) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", abort);
        if (error) { reject(error); return; }
        if (response?.ok !== true) {
          const status = safeHttpStatus(response?.status);
          reject(diagnosticError(text(response?.error) || "background subtitle download failed", {
            stage: "subtitle", reason: status ? "http_error" : "request_failed", ...(status ? { httpStatus: status } : {})
          }));
          return;
        }
        resolve({
          text: text(response.text),
          contentType: text(response.contentType),
          status: safeHttpStatus(response.status) ?? undefined
        });
      };
      const abort = () => finish(new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const returned: unknown = sendMessage({ type: "BILAYER_FETCH_SUBTITLE", url }, (response?: unknown) => {
          if (runtime?.runtime?.lastError) { finish(new Error(runtime.runtime.lastError.message ?? "background unavailable")); return; }
          finish(null, object(response) ?? {});
        });
        if (returned && typeof (returned as PromiseLike<unknown>).then === "function") {
          void (returned as PromiseLike<unknown>).then((response) => finish(null, object(response) ?? {}), (error: unknown) => {
            finish(error instanceof Error ? error : new Error(String(error)));
          });
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  function subtitleReadDiagnostic(response: SubtitleResponse, cues: Cue[]): ReadDiagnostic | null {
    if (cues.length > 0) return null;
    const status = safeHttpStatus(response.status);
    return {
      stage: "subtitle",
      reason: text(response.text).trim() ? "no_cues" : "response_unreadable",
      ...(status ? { httpStatus: status } : {})
    };
  }

  function diagnosticError(message: string, readDiagnostic: ReadDiagnostic): SubtitleParseError {
    const error = new Error(message) as SubtitleParseError;
    error.readDiagnostic = readDiagnostic;
    return error;
  }

  function safeHttpStatus(value: unknown): number | null {
    const status = Number(value);
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  }
  function clearPlayerContext({ preserveContextKey }: { preserveContextKey?: string } = {}): void {
    for (const pendingRequest of [...pending.values()]) pendingRequest.cancel();
    movieId = "";
    if (!preserveContextKey || workMetadata?.contextKey !== preserveContextKey) workMetadata = null;
    tracks.clear();
    rawMenuTracks = [];
    lastReport = null;
    notifySelection(unknownSelection(), "external");
    dom.refresh();
  }
  return {
    capabilities: "L2",
    siteId: "netflix",
    mediaContext,
    async readEpisodePlot() {
      const context = mediaContext();
      if (!context?.isPlaybackPage || movieId !== context.watchId) return undefined;
      const reply = await request("query-episode-plot", {}, undefined, 750);
      const plot = readNetflixPlotContext(reply.plot, context.watchId);
      if (context.netflixId && context.netflixId !== plot?.netflixId) return undefined;
      return plot;
    },
    injectBridge: async () => {
      if (disposed || !mediaContext()?.isPlaybackPage) return false;
      try {
        await injectScript("/netflix-page-bridge.js", {
          modifyScript: (script) => {
            script.async = false;
          }
        });
        requestTracks();
        return true;
      } catch {
        return false;
      }
    },
    requestTracks,
    observePageData(listener) {
      if (!disposed) {
        reports.add(listener);
        if (lastReport) listener(lastReport);
      }
      return () => {
        reports.delete(listener);
      };
    },
    nativeSelection: {
      async read() {
        if (selection.contextKey !== mediaContext()?.contextKey) clearPlayerContext();
        if (disposed) return unknownSelection();
        // Chrome 111 尚无 Promise.withResolvers；保留可运行于最低版本的 executor。
        return new Promise((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            selections.delete(stop);
            cleanups.delete(finish);
            resolve(selection);
          };
          const stop = (_event: NativeSelectionEvent) => finish();
          const timer = setTimeout(finish, 1800);
          cleanups.add(finish);
          selections.add(stop);
          requestTracks();
        });
      },
      select,
      observe(listener) {
        if (!disposed) {
          selections.add(listener);
          listener({ snapshot: selection, cause: "external" });
        }
        return () => {
          selections.delete(listener);
        };
      }
    },
    nativeMenu,
    controls: { getMount: dom.mount, getAnchor: dom.anchor, observe: dom.observe },
    geometry: {
      coordinateSpace: "viewport",
      getMountTarget: () => doc.fullscreenElement ?? doc.documentElement,
      getFrame: dom.snapshot,
      observe: (listener) => dom.observe(() => listener(dom.snapshot()))
    },
    findVideo: dom.findVideo,
    observeVideos(listener) {
      let previous: HTMLVideoElement | null | undefined;
      return dom.observe(() => {
        const video = dom.findVideo();
        if (video !== previous) {
          previous = video;
          listener(video);
        }
      });
    },
    bindPlayback(video, handlers: PlaybackHandlers = {}) {
      const bindings = Object.entries(handlers).filter(([type]) => type !== "fullscreenchange");
      for (const [type, handler] of bindings) video.addEventListener(type, handler);
      const fullscreen = bindFullscreenChange(doc, handlers.fullscreenchange);
      const cleanup = () => {
        for (const [type, handler] of bindings) video.removeEventListener(type, handler);
        fullscreen();
        cleanups.delete(cleanup);
      };
      cleanups.add(cleanup);
      return cleanup;
    },
    setNativeSubtitlesHidden: dom.setHidden,
    loadTrack,
    subtitleReadDiagnostic,
    clearPlayerContext,
    dispose() {
      if (disposed) return;
      selectSequence++;
      post("dispose-netflix-bridge");
      for (const request of [...pending.values()]) request.cancel();
      menuController?.dispose();
      menuController = null;
      for (const cleanup of [...cleanups]) cleanup();
      dom.dispose();
      disposed = true;
      win.removeEventListener("message", onMessage);
      reports.clear();
      selections.clear();
      tracks.clear();
    }
  };
}
export { normalizeTracks };
