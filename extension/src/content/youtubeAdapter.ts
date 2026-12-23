
// [INPUT]: 当前播放路由、YouTube 页面桥与播放器 DOM。
// [OUTPUT]: 提供 L2 轨道、原生选择和正文读取，读取失败附带白名单诊断。
// [POS]: YouTube 内容适配器。轨道和正文分别按请求身份与路由世代结算。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as sharedSiteRegistry from "../siteRegistry";
import { createBilibiliGeometry } from "./bilibiliGeometry";
import { bindFullscreenChange, installFullscreenHostManagement, pickMountTarget } from "./fullscreenMount";
import { createDeferred } from "./deferred";
import {
  normalizeYouTubeCueResponse,
  normalizeYouTubeTrackList,
  normalizeTranslationLanguages,
  recommendedYouTubeTrackKey,
  selectionTrackKeyFor,
  trackIdentityForRecord,
  youtubeTracksFingerprint
} from "./youtubeTracks";
import {
  createYouTubeNativeSelection,
  SELECTION_CHANGED_TYPE,
  SELECTION_REPLY_TYPE,
  SET_REPLY_TYPE
} from "./youtubeSelection";
import { createYouTubeSubtitleToggle } from "./youtubeSubtitleToggle";
import { createYouTubeCueReader, youtubeCueReadError } from "./youtubeCues";
import { createYouTubeNativeMenu } from "./youtubeNativeMenu";
import type { BilibiliGeometry } from "./bilibiliGeometry";
import type {
  SubtitleResponse, AdapterGeometrySnapshot, AdapterControls, Disposer,
  NativeMenuController, PlaybackHandlers, SiteAdapter, SiteTrackReport
} from "./siteAdapter";
import type { Cue, MediaContext, NativeSelectionEvent, Track } from "../runtimeTypes";
import type { TranslationLanguageOption } from "./siteAdapter";
import type { YouTubeNativeSelection } from "./youtubeSelection";
import type { YouTubeTrackList } from "./youtubeTracks";
import type { YouTubeSubtitleToggle } from "./youtubeSubtitleToggle";
import type { YouTubeCueReader } from "./youtubeCues";
import type { YouTubeNativeMenu } from "./youtubeNativeMenu";

type CueList = Cue[];
type YouTubeL2 = Extract<SiteAdapter, { capabilities: "L2" }>;

/** siteRegistry 的播放页路由事实；字段与 registry 的冻结返回值一致。 */
type AdapterMediaContext = MediaContext;

/** adapter 只消费 registry 的这两项判定，便于测试按需替换。 */
interface SiteRegistryModule {
  siteForUrl?(url: unknown, options?: { includePlanned?: boolean }): AdapterMediaContext | null;
  allowsSubtitleUrl?(pageUrl: string, subtitleUrl: string): boolean;
}

/** 主世界轨道快照：videoId / captionTracks / 推荐索引是唯一可采信字段。 */
interface YouTubeTrackPayload {
  videoId?: unknown;
  requestId?: unknown;
  captionTracks?: unknown;
  translationLanguages?: unknown;
  reportedTrackCount?: unknown;
  recommendedCaptionIndex?: unknown;
}

/** 轨道查询单飞：requestId 与世代共同 fence 迟到响应。 */
interface PendingTrackQuery {
  contextKey: string;
  generation: number;
  resolve(ready: boolean): void;
  timer: ReturnType<typeof setTimeout>;
  force: boolean;
}

/** 最近一次权威快照：随 routeGeneration 失效。 */
interface LatestTrackReport {
  contextKey: string;
  generation: number;
  report: SiteTrackReport;
  list: YouTubeTrackList;
}

export interface YouTubeAdapterOptions {
  runtime?: unknown;
  registry?: SiteRegistryModule;
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
}

/** YouTube adapter 的完整表面：L2 合同加站点私有的语言投影与全屏挂载回调。 */
export interface YouTubeAdapter extends YouTubeL2 {
  setTranslationLanguage(value: string): boolean;
  getTranslationLanguages(): TranslationLanguageOption[];
  getSubtitleCues(track: Track, options?: { signal?: AbortSignal }): Promise<Cue[]>;
  installFullscreenManagement(host: HTMLElement): void;
}

function createYouTubeAdapter({
  runtime,
  registry = sharedSiteRegistry,
  pageWindow = window,
  pageDocument = document
}: YouTubeAdapterOptions = {}): YouTubeAdapter {
  const siteRegistry = registry;
  const scope: { browser?: typeof chrome; chrome?: typeof chrome } = globalThis;
  const extensionApi = asObject(runtime ?? scope.browser ?? scope.chrome);
  const subscribers = new Set<(report: SiteTrackReport) => void>();
  const bridgeFlights = new Map<string, Promise<boolean>>();
  const trackQueryFlights = new Map<string, Promise<boolean>>();
  const pendingTrackQueries = new Map<string, PendingTrackQuery>();
  let videoObserver: MutationObserver | null = null;
  let playerContextId = "";
  let lastTrackFingerprint = "";
  let routeGeneration = 0;
  let requestSequence = 0;
  let selectionSequence = 0;
  let bridgeReadyContextKey = "";
  let latestTrackReport: LatestTrackReport | null = null;
  let nativeStyle: HTMLStyleElement | null = null;
  let disposed = false;
  let nativeMenuActive = true;
  let nativeMenuController: NativeMenuController | null = null;
  let translationLanguageCode = "zh-Hans";
  const BRIDGE_INSTALL_TIMEOUT_MS = 2000;
  const TRACK_HANDSHAKE_TIMEOUT_MS = 1800;
  /** 观察器类从页面 window 取，缺省时退回宿主全局；测试与站点都只看同一来源。 */
  function mutationObserverClass(): typeof MutationObserver | null {
    const Candidate = pageWindow.MutationObserver ?? globalThis.MutationObserver;
    return typeof Candidate === "function" ? Candidate : null;
  }

  const playerGeometry: BilibiliGeometry = createBilibiliGeometry({
    pageWindow, pageDocument, findVideo, getPlayerRoot, getOverlayMountTarget, getControlsRoot: findControlsBar
  });

  const selection: YouTubeNativeSelection = createYouTubeNativeSelection({
    post: (message, origin) => pageWindow.postMessage(message, origin),
    origin: () => pageWindow.location.origin,
    context: () => {
      const context = mediaContext();
      return context ? { contextKey: context.contextKey, watchId: context.watchId } : null;
    },
    recommendedKeyFor: (index) => latestTrackReport
      ? recommendedYouTubeTrackKey(latestTrackReport.list, index)
      : null,
    trackKeyFor: (identity) => selectionTrackKeyFor(currentTrackList(), identity),
    identityFor: (trackKey) => {
      const record = currentTrackList().records.get(trackKey);
      return record ? trackIdentityForRecord(record) : null;
    },
    nextRequestId: () => `youtube-sel:${mediaContext()?.watchId ?? "unknown"}:${++selectionSequence}`
  });

  const cues: YouTubeCueReader = createYouTubeCueReader({
    post: (message) => pageWindow.postMessage(message, pageWindow.location.origin),
    origin: () => pageWindow.location.origin,
    context: () => {
      const context = mediaContext();
      return context
        ? { contextKey: context.contextKey, watchId: context.watchId, isPlaybackPage: context.isPlaybackPage }
        : null;
    },
    identityFor: (trackKey) => {
      const record = currentTrackList().records.get(trackKey);
      return record ? trackIdentityForRecord(record) : null;
    },
    generation: () => routeGeneration
  });

  const subtitleToggle: YouTubeSubtitleToggle = createYouTubeSubtitleToggle({
    pageWindow, pageDocument, getPlayerRoot
  });

  const rawNativeMenu: YouTubeNativeMenu = createYouTubeNativeMenu({
    pageWindow,
    pageDocument,
    getPlayerRoot,
    getTrackLabels: () => currentTrackList().tracks.filter(track => track.origin !== "site-translation").map(track => track.label),
    isActive: () => !disposed && nativeMenuActive && Boolean(mediaContext()?.isPlaybackPage)
  });
  const nativeMenu: YouTubeNativeMenu = {
    observe(options) {
      nativeMenuController = rawNativeMenu.observe(options);
      return nativeMenuController;
    },
    setActive(active) {
      nativeMenuActive = active;
    },
    close: () => rawNativeMenu.close()
  };

  function currentTrackList(): YouTubeTrackList {
    const context = mediaContext();
    if (latestTrackReport && context?.contextKey === latestTrackReport.contextKey &&
        latestTrackReport.generation === routeGeneration) return latestTrackReport.list;
    return { tracks: [], indexKeys: [], records: new Map(), asrKeys: new Set() };
  }

  /**
   * 轨道快照是下载事务唯一的身份来源：公开投影之外的 key → 原生身份只在 adapter 内保存。
   * 显式 setTranslationLanguage 重建清单时同样走这里，避免旧身份泄漏到新目标。
   */
  function mediaContext(url: string = pageWindow.location.href): AdapterMediaContext | null {
    if (disposed) return null;
    const context = siteRegistry?.siteForUrl?.(url);
    if (context?.siteId !== "youtube" || !context.active || !context.mediaId) return null;
    return context;
  }

  function getWorkTitle(): string {
    const context = mediaContext();
    if (!context?.isPlaybackPage) return "";
    const watch = pageDocument.querySelector('ytd-watch-flexy[video-id]');
    if (!watch || watch.hasAttribute("hidden") || watch.getAttribute("video-id") !== context.watchId) return "";
    return (watch.querySelector("h1 yt-formatted-string")?.textContent ?? "").trim().slice(0, 500);
  }

  function onWindowMessage(event: MessageEvent): void {
    if (disposed || event.source !== pageWindow || event.origin !== pageWindow.location.origin) return;
    const message = asObject(event.data);
    if (!message || message.source !== "bilayer-bridge") return;
    const type = typeof message.type === "string" ? message.type : "";
    if (type === SELECTION_REPLY_TYPE || type === SET_REPLY_TYPE || type === SELECTION_CHANGED_TYPE) {
      selection.handleMessage(type, asObject(message.payload) ?? {});
      return;
    }
    if (type === "youtube-caption-body") {
      cues.handleMessage(asObject(message.payload));
      return;
    }
    if (type !== "youtube-caption-tracks") return;
    const context = mediaContext();
    const payload = asObject(message.payload) as YouTubeTrackPayload | null;
    if (!payload) return;
    const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
    const pending = pendingTrackQueries.get(requestId);
    if (!pending || !context || payload.videoId !== context.watchId ||
        pending.contextKey !== context.contextKey || !isCurrentContext(context, pending.generation) ||
        !Array.isArray(payload.captionTracks)) return;

    const list = normalizeYouTubeTrackList(payload, {
      videoId: context.watchId, translationTarget: translationLanguageCode
    });
    const tracksUnread = list.tracks.length === 0 && Number.isSafeInteger(payload.reportedTrackCount) &&
      Number(payload.reportedTrackCount) > 0;
    const readDiagnostic = tracksUnread ? { stage: "tracks", reason: "tracks_unrecognized" } : null;
    const fingerprint = youtubeTracksFingerprint(
      list.tracks, tracksUnread, payload.reportedTrackCount, payload.recommendedCaptionIndex
    );
    const videoId = String(payload.videoId);
    const contextChanged = Boolean(playerContextId && playerContextId !== videoId);
    playerContextId = videoId;
    const report: SiteTrackReport = {
      payload, tracks: list.tracks, contextChanged, playerApi: true, tracksUnread, tracksComplete: true,
      contextKey: context.contextKey,
      ...(readDiagnostic ? { readDiagnostic } : {}),
    };
    latestTrackReport = { contextKey: context.contextKey, generation: pending.generation, report, list };
    selection.refreshBaseline();
    if (fingerprint === lastTrackFingerprint && !contextChanged && !pending.force) {
      finishTrackQuery(requestId, true);
      return;
    }
    lastTrackFingerprint = fingerprint;
    for (const subscriber of subscribers) deliverReport(subscriber, report);
    finishTrackQuery(requestId, true);
  }

  /** 轨道快照是 R8 推荐索引的来源：selection 回复只带索引，key 映射始终按当前清单解析。 */
  function deliverReport(subscriber: (report: SiteTrackReport) => void, report: SiteTrackReport): void {
    try { subscriber(report); }
    catch { /* 单个消费者故障不应阻断本次 bridge 握手或其他订阅者。 */ }
  }
  pageWindow.addEventListener("message", onWindowMessage);

  function nextRequestId(context: AdapterMediaContext): string {
    requestSequence += 1;
    return `youtube:${context.watchId}:${requestSequence}`;
  }

  // 后台固定 MAIN 注入避开页面 CSP；保留安装截止、contextKey/media 前后 fence 与按 contextKey 单飞。
  function injectBridge(): Promise<boolean> {
    const context = mediaContext();
    if (!context) return Promise.resolve(false);
    if (bridgeReadyContextKey === context.contextKey) return Promise.resolve(true);
    const flight = bridgeFlights.get(context.contextKey);
    if (flight) return flight;

    const generation = routeGeneration;
    const install: Promise<boolean> = Promise.resolve().then(async () => {
      if (!isCurrentContext(context, generation)) return false;
      const response = asObject(await bounded(installBridgeMessage(context.watchId), BRIDGE_INSTALL_TIMEOUT_MS));
      if (!response?.ok || response.videoId !== context.watchId || !isCurrentContext(context, generation)) return false;
      const ready = await queryCurrentTracks(context, generation);
      if (ready && isCurrentContext(context, generation)) bridgeReadyContextKey = context.contextKey;
      return ready && isCurrentContext(context, generation);
    }).catch(() => false).finally(() => {
      if (bridgeFlights.get(context.contextKey) === install) bridgeFlights.delete(context.contextKey);
    });
    bridgeFlights.set(context.contextKey, install);
    return install;
  }

  function installBridgeMessage(videoId: string): Promise<unknown> {
    try {
      const api = asObject(extensionApi?.runtime);
      const sendMessage = api?.sendMessage;
      if (typeof sendMessage !== "function") return Promise.resolve(null);
      return Promise.resolve(sendMessage.call(api, { type: "BILAYER_INSTALL_YOUTUBE_BRIDGE", videoId }))
        .catch(() => null);
    } catch { return Promise.resolve(null); }
  }

  function bounded(promise: Promise<unknown>, timeoutMs: number): Promise<unknown> {
    const { promise: wrapped, resolve } = createDeferred<unknown>();
    let settled = false;
    const timer = setTimeout(() => finish(null), timeoutMs);
    function finish(value: unknown): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }
    promise.then(finish, () => finish(null));
    return wrapped;
  }

  function queryCurrentTracks(
    context: AdapterMediaContext,
    generation: number,
    { force = false }: { force?: boolean } = {}
  ): Promise<boolean> {
    const existing = trackQueryFlights.get(context.contextKey);
    if (existing) {
      if (force) {
        for (const pending of pendingTrackQueries.values()) {
          if (pending.contextKey === context.contextKey && pending.generation === generation) pending.force = true;
        }
      }
      return existing;
    }

    const requestId = nextRequestId(context);
    const { promise, resolve } = createDeferred<boolean>();
    const timer = setTimeout(() => finishTrackQuery(requestId, false), TRACK_HANDSHAKE_TIMEOUT_MS);
    pendingTrackQueries.set(requestId, { contextKey: context.contextKey, generation, resolve, timer, force });
    try {
      pageWindow.postMessage({ source: "bilayer-bridge", type: "query-youtube-caption-tracks", requestId }, pageWindow.location.origin);
    } catch { finishTrackQuery(requestId, false); }
    const pending: Promise<boolean> = promise.finally(() => {
      if (trackQueryFlights.get(context.contextKey) === pending) trackQueryFlights.delete(context.contextKey);
    });
    trackQueryFlights.set(context.contextKey, pending);
    return pending;
  }

  function finishTrackQuery(requestId: string, ready: boolean): void {
    const pending = pendingTrackQueries.get(requestId);
    if (!pending) return;
    pendingTrackQueries.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(Boolean(ready && isCurrentContext(mediaContext(), pending.generation)));
  }

  function isCurrentContext(context: AdapterMediaContext | null, generation: number): boolean {
    return !disposed && generation === routeGeneration && context?.mediaId === mediaContext()?.mediaId &&
      context?.contextKey === mediaContext()?.contextKey;
  }

  function observePageData(subscriber: (report: SiteTrackReport) => void): Disposer {
    subscribers.add(subscriber);
    const context = mediaContext();
    if (latestTrackReport && context?.contextKey === latestTrackReport.contextKey &&
        latestTrackReport.generation === routeGeneration) deliverReport(subscriber, latestTrackReport.report);
    return () => { subscribers.delete(subscriber); };
  }

  function requestTracks({ force = false }: { force?: boolean } = {}): boolean {
    const context = mediaContext();
    if (!context) return false;
    const generation = routeGeneration;
    if (bridgeReadyContextKey !== context.contextKey) {
      void injectBridge().then((ready) => {
        if (ready && force && isCurrentContext(context, generation)) {
          void queryCurrentTracks(context, generation, { force: true });
        }
      });
      return true;
    }
    void queryCurrentTracks(context, generation, { force }).then((ready) => {
      if (!ready && bridgeReadyContextKey === context.contextKey && isCurrentContext(context, generation)) bridgeReadyContextKey = "";
    });
    return true;
  }

  function setTranslationLanguage(value: string): boolean {
    const next = value || "zh-Hans";
    if (next === translationLanguageCode) return false;
    translationLanguageCode = next;
    const context = mediaContext();
    if (!latestTrackReport || context?.contextKey !== latestTrackReport.contextKey ||
        latestTrackReport.generation !== routeGeneration) return true;
    const payload = asObject(latestTrackReport.report.payload) as YouTubeTrackPayload | null;
    if (!payload) return true;
    const list = normalizeYouTubeTrackList(payload, {
      videoId: context.watchId, translationTarget: translationLanguageCode
    });
    const tracksUnread = list.tracks.length === 0 && Number.isSafeInteger(payload.reportedTrackCount) &&
      Number(payload.reportedTrackCount) > 0;
    const readDiagnostic = tracksUnread ? { stage: "tracks", reason: "tracks_unrecognized" } : null;
    const report: SiteTrackReport = { ...latestTrackReport.report, tracks: list.tracks, tracksUnread, readDiagnostic };
    latestTrackReport = { ...latestTrackReport, report, list };
    lastTrackFingerprint = youtubeTracksFingerprint(
      list.tracks, tracksUnread, payload.reportedTrackCount, payload.recommendedCaptionIndex
    );
    for (const subscriber of subscribers) deliverReport(subscriber, report);
    return true;
  }

  function getTranslationLanguages(): TranslationLanguageOption[] {
    const current = latestTrackReport;
    const payload = asObject(current?.report.payload);
    // 只有至少一条可翻译基础轨时才公开目标语言，避免把不可达选项展示给用户。
    if (!current || ![...current.list.records.values()].some((record) => record.translatable)) return [];
    return normalizeTranslationLanguages(payload?.translationLanguages);
  }

  function normalizeSubtitleResponse(response: SubtitleResponse = {}, track?: Track): CueList {
    const list = currentTrackList();
    return normalizeYouTubeCueResponse(response, track ?? fallbackTrack(), list.asrKeys);
  }

  /** 无轨道参数时按非 ASR 处理：只有明确 ASR 轨才整理句组。 */
  function fallbackTrack(): Track {
    return { key: "", label: "", language: "", type: "manual", format: "text", origin: "human" };
  }

  function findVideo(): HTMLVideoElement | null {
    if (!mediaContext()?.isPlaybackPage) return null;
    const player = pageDocument.querySelector("#movie_player") ?? pageDocument.querySelector("ytd-player");
    return player?.querySelector?.("video") ?? pageDocument.querySelector("video");
  }

  function getPlayerRoot(): Element | null {
    if (!mediaContext()?.isPlaybackPage) return null;
    const video = findVideo();
    const root = video?.closest?.(".html5-video-player") ?? video?.closest?.("#movie_player") ??
      pageDocument.querySelector("#movie_player");
    if (!video || !root || root.isConnected === false || !establishesContainingBlock(root)) return null;
    if (typeof root.contains === "function" && !root.contains(video)) return null;
    const bounds = root.getBoundingClientRect?.();
    if (bounds && (!(bounds.width > 0) || !(bounds.height > 0))) return null;
    return root;
  }

  function getOverlayMountTarget(): Element | null {
    return pickMountTarget(getPlayerRoot, isSupportedFullscreenTarget) ?? getPlayerRoot();
  }

  function isSupportedFullscreenTarget(target: Element): boolean {
    if (String(target?.tagName ?? "").toLowerCase() === "video" || !establishesContainingBlock(target)) return false;
    const video = findVideo();
    return Boolean(video && (target === getPlayerRoot() || target.contains?.(video)));
  }

  function findControlsBar(): Element | null {
    return getPlayerRoot()?.querySelector(".ytp-chrome-bottom") ?? null;
  }

  function geometrySnapshot(): AdapterGeometrySnapshot {
    const mount = getOverlayMountTarget();
    const root = getPlayerRoot();
    const controls = findControlsBar() ?? findSettingsMount()?.host ?? null;
    const controlsBounds = boundsOf(controls);
    const style = controls ? pageWindow.getComputedStyle?.(controls) : null;
    return {
      frame: mount ? playerGeometry.getPlayerFrame(mount) : null,
      playerBounds: boundsOf(root),
      controlsBounds,
      controlsVisible: !!controlsBounds && !root?.classList?.contains("ytp-autohide")
        && style?.display !== "none" && style?.visibility !== "hidden" && style?.opacity !== "0"
    };
  }

  const adapterGeometry = {
    coordinateSpace: "player" as const,
    getMountTarget: getOverlayMountTarget,
    getFrame: geometrySnapshot,
    observe(listener: (snapshot: AdapterGeometrySnapshot) => void): Disposer {
      return playerGeometry.observePlayerGeometry(() => listener(geometrySnapshot()));
    }
  };

  function findSettingsMount(): { host: Element; before: Element | null } | null {
    if (!mediaContext()) return null;
    const player = pageDocument.querySelector("ytd-player") ?? getPlayerRoot();
    const controls = player?.querySelector(".ytp-right-controls");
    if (!controls) return null;
    const before = controls.querySelector(".ytp-subtitles-button") ?? controls.querySelector(".ytp-settings-button");
    return { host: before?.parentElement ?? controls, before };
  }

  const adapterControls: AdapterControls = {
    getMount: findSettingsMount,
    getAnchor(): Element | null {
      const mount = findSettingsMount();
      return mount?.before ?? mount?.host?.lastElementChild ?? null;
    },
    observe(listener: () => void): Disposer {
      const Observer = mutationObserverClass();
      const stableRoot = pageDocument.documentElement;
      if (!Observer || !stableRoot) return () => {};
      const controlsRoot = (): Element | null =>
        pageDocument.querySelector("ytd-player") ?? pageDocument.querySelector("#movie_player");
      let observedControls: Element | null = controlsRoot();
      let scheduled = false;
      let active = true;
      const hasControlsRoot = (node: Node): boolean => {
        if (observedControls && (node === observedControls || node.contains(observedControls))) return true;
        if (node.nodeType !== 1) return false;
        const element = node as Element;
        return element.matches("ytd-player, #movie_player") || element.querySelector("ytd-player, #movie_player") !== null;
      };
      const observer = new Observer((records) => {
        if (!active) return;
        let rootMayHaveChanged = false;
        for (const record of records) {
          if (!record || (record.target == null && !record.addedNodes && !record.removedNodes)) {
            schedule();
            return;
          }
          if (observedControls && (record.target === observedControls || observedControls.contains(record.target))) {
            schedule();
            return;
          }
          for (const node of record.addedNodes ?? []) if (hasControlsRoot(node)) rootMayHaveChanged = true;
          for (const node of record.removedNodes ?? []) if (hasControlsRoot(node)) rootMayHaveChanged = true;
          if (rootMayHaveChanged) break;
        }

        if (rootMayHaveChanged) {
          const next = controlsRoot();
          if (next !== observedControls) {
            observedControls = next;
            schedule();
            return;
          }
        }
      });
      function schedule(): void {
        if (scheduled) return;
        scheduled = true;
        const requestFrame = pageWindow.requestAnimationFrame ?? globalThis.requestAnimationFrame;
        const run = (): void => {
          scheduled = false;
          if (active) listener();
        };
        if (typeof requestFrame !== "function") {
          run();
          return;
        }
        requestFrame.call(pageWindow, run);
      }
      try { observer.observe(stableRoot, { childList: true, subtree: true }); }
      catch {
        observer.disconnect();
        return () => {};
      }
      return () => {
        active = false;
        observer.disconnect();
      };
    }
  };

  function observeVideos(onVideo: (video: HTMLVideoElement | null) => void): Disposer {
    const Observer = mutationObserverClass();
    if (!Observer) return () => {};
    videoObserver = new Observer(() => {
      onVideo(findVideo());
      playerGeometry.syncTargets();
    });
    videoObserver.observe(pageDocument.documentElement, { childList: true, subtree: true });
    onVideo(findVideo());
    playerGeometry.syncTargets();
    return () => {
      videoObserver?.disconnect();
      videoObserver = null;
    };
  }

  function bindPlayback(video: HTMLVideoElement, handlers: PlaybackHandlers = {}): Disposer {
    if (!video) return () => {};
    const candidates: Array<[string, (() => void) | undefined]> = ["timeupdate", "seeked", "ratechange", "play", "pause"]
      .map((type) => [type, handlers[type as keyof PlaybackHandlers]]);
    const bindings = candidates.filter((entry): entry is [string, () => void] => typeof entry[1] === "function");
    for (const [type, handler] of bindings) video.addEventListener(type, handler);
    const unbindFullscreen = bindFullscreenChange(pageDocument, handlers.fullscreenchange);
    return () => {
      for (const [type, handler] of bindings) video.removeEventListener(type, handler);
      unbindFullscreen();
    };
  }

  function installFullscreenManagement(host: HTMLElement): void {
    installFullscreenHostManagement(host, getPlayerRoot, isSupportedFullscreenTarget);
  }

  function establishesContainingBlock(element: Element): boolean {
    if (!element) return false;
    const getStyle = pageWindow.getComputedStyle ?? globalThis.getComputedStyle;
    if (typeof getStyle !== "function") return false;
    let style: CSSStyleDeclaration | null;
    try { style = getStyle.call(pageWindow, element); } catch { return false; }
    if (!style) return false;
    const nonStaticPosition = typeof style.position === "string" && style.position !== "static";
    const createsContainingBlock = [style.transform, style.filter, style.perspective, style.backdropFilter]
      .some((value) => typeof value === "string" && value !== "none");
    const containment = String(style.contain ?? "");
    const willChange = String(style.willChange ?? "");
    const contained = /(?:layout|paint|strict|content)/.test(containment) ||
      /(?:transform|filter|perspective)/.test(willChange) || style.contentVisibility === "auto";
    return nonStaticPosition || createsContainingBlock || contained;
  }

  function boundsOf(target: Element | null): { left: number; top: number; width: number; height: number } | null {
    const bounds = target?.getBoundingClientRect?.();
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return null;
    return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
  }

  function setNativeSubtitlesHidden(hidden: boolean): void {
    if (hidden && !nativeStyle) {
      nativeStyle = pageDocument.createElement("style");
      nativeStyle.id = "bilayer-youtube-native-hide-style";
      nativeStyle.textContent = ".ytp-caption-window-container,.ytp-caption-segment{visibility:hidden!important;display:none!important}";
      pageDocument.documentElement.append(nativeStyle);
    } else if (!hidden && nativeStyle) {
      nativeStyle.remove();
      nativeStyle = null;
    }
  }

  function clearPlayerContext(): void {
    routeGeneration += 1;
    cues.cancelAll(true);
    bridgeReadyContextKey = "";
    latestTrackReport = null;
    playerContextId = "";
    lastTrackFingerprint = "";
    selection.clear();
    rawNativeMenu.close();
    cancelTrackQueries();
  }

  function cancelTrackQueries(): void {
    for (const [requestId, pending] of pendingTrackQueries) {
      pendingTrackQueries.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    routeGeneration += 1;
    videoObserver?.disconnect();
    videoObserver = null;
    playerGeometry.dispose();
    subtitleToggle.dispose();
    nativeMenuController?.dispose();
    nativeMenuController = null;
    selection.clear();
    pageWindow.removeEventListener("message", onWindowMessage);
    cancelTrackQueries();
    cues.cancelAll(true);
    subscribers.clear();
    nativeStyle?.remove();
    nativeStyle = null;
  }

  return Object.freeze({
    siteId: "youtube",
    capabilities: "L2" as const,
    mediaContext,
    getWorkTitle,
    setTranslationLanguage,
    getTranslationLanguages,
    normalizeSubtitleResponse,
    injectBridge,
    observePageData,
    requestTracks,
    findVideo,
    installFullscreenManagement,
    async getSubtitleCues(track: Track, options?: { signal?: AbortSignal }) {
      const response = await cues.loadTrack(track, options);
      const normalized = normalizeSubtitleResponse(response, track);
      if (!normalized.length) throw youtubeCueReadError("no_cues");
      return normalized;
    },
    loadTrack: (track: Track, options?: { signal?: AbortSignal }) => cues.loadTrack(track, options),
    nativeSelection: {
      read: () => selection.read(),
      select: (trackKey: string, options: { signal: AbortSignal }) => selection.select(trackKey, options),
      observe: (listener: (event: NativeSelectionEvent) => void) => selection.observe(listener)
    },
    nativeMenu,
    subtitleToggle: {
      bind: (options: { onToggleVisibility(): void }) => subtitleToggle.bind(options)
    },
    geometry: adapterGeometry,
    controls: adapterControls,
    controlsBehavior: Object.freeze({
      displayToggleWithNativeMenu: true,
      keepButtonWithNativeMenu: true,
      pinBeforeAnchor: true,
      omitSlotMargin: true,
      hideNativeStyle: "ytd-player .ytp-subtitles-button,#movie_player .ytp-subtitles-button{display:none!important}",
    }),
    observeVideos,
    bindPlayback,
    setNativeSubtitlesHidden,
    clearPlayerContext,
    dispose
  });
}

/** 外部消息一律先按对象收窄；数组与 null 都不算载荷。 */
function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

export { createYouTubeAdapter };
