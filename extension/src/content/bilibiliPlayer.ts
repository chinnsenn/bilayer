
import { createBilibiliControls } from "./bilibiliControls";
import { createBilibiliAdapterGeometry } from "./bilibiliGeometry";
import { createBilibiliNativeSelection } from "./bilibiliNativeSelection";
import { recommendTrackKey } from "./bilibiliTracks";
import { bindFullscreenChange, pickMountTarget } from "./fullscreenMount";
import type { BilibiliControls } from "./bilibiliControls";
import type { BilibiliAdapterGeometry } from "./bilibiliGeometry";
import type { BilibiliNativeSelection } from "./bilibiliNativeSelection";
import type { PlaybackHandlers } from "./siteAdapter";
import type { MediaContext, Track } from "../runtimeTypes";

/** 播放器事件：bridge 之外只有 video 自身事件，没有站点私有注册点。 */
const BILIBILI_PLAYBACK_EVENTS = ["timeupdate", "seeked", "ratechange", "play", "pause"] as const;

export interface BilibiliPlayerOptions {
  pageWindow: Window & typeof globalThis;
  pageDocument: Document;
  routeContext(url?: string): MediaContext | null;
  getTracks(): Track[];
}

export interface BilibiliPlayer {
  readonly controls: BilibiliControls;
  readonly geometry: BilibiliAdapterGeometry;
  readonly selection: BilibiliNativeSelection;
  findVideo(): HTMLVideoElement | null;
  observeVideos(onVideo: (video: HTMLVideoElement | null) => void): () => void;
  bindPlayback(video: HTMLVideoElement, handlers?: PlaybackHandlers): () => void;
  setNativeSubtitlesHidden(hidden: boolean): void;
  isSupportedFullscreenTarget(target: Element): boolean;
  rebindForReport(confirmContext: boolean): void;
  dispose(): void;
}

export function createBilibiliPlayer({
  pageWindow,
  pageDocument,
  routeContext,
  getTracks
}: BilibiliPlayerOptions): BilibiliPlayer {
  let playerObserver: MutationObserver | null = null;
  let rootObserver: MutationObserver | null = null;
  let observedVideo: HTMLVideoElement | null = null;
  let nativeStyle: HTMLStyleElement | null = null;

  function findVideo(): HTMLVideoElement | null {
    return (pageDocument.querySelector?.("video") ?? null) as HTMLVideoElement | null;
  }

  function establishesContainingBlock(element: Element): boolean {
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

  function getPlayerRoot(): Element | null {
    if (!routeContext()) return null;
    const video = findVideo();
    const videoWrap = video?.closest?.(".bpx-player-video-wrap");
    const root = video?.closest?.(".bpx-player-container")
      ?? pageDocument.querySelector?.(".bpx-player-container") ?? null;
    if (!video || !videoWrap || !root || root.isConnected === false || !establishesContainingBlock(root)) return null;
    if (typeof root.contains === "function" && (!root.contains(video) || !root.contains(videoWrap))) return null;
    const bounds = root.getBoundingClientRect?.();
    if (bounds && (!(bounds.width > 0) || !(bounds.height > 0))) return null;
    return root;
  }

  function isSupportedFullscreenTarget(target: Element): boolean {
    const tagName = String(target?.tagName ?? "").toLowerCase();
    if (tagName === "video") return false;
    const video = findVideo();
    return Boolean(video && (target === getPlayerRoot() || target.contains?.(video)));
  }

  /** 全屏根仍由 adapter 解析；公共层只经 geometry 拿到可挂载事实。 */
  function getMountTarget(): Element | null {
    return pickMountTarget(getPlayerRoot, isSupportedFullscreenTarget) ?? getPlayerRoot();
  }

  function documentLanguage(): string {
    const lang = pageDocument.documentElement?.getAttribute?.("lang") ?? "";
    return /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i.test(lang) ? lang : "zh-CN";
  }

  const controls: BilibiliControls = createBilibiliControls({
    pageWindow, pageDocument, canMount: () => routeContext() !== null
  });

  function findControlsRoot(): Element | null {
    // 优先取真实底部控制栏，避免 .bpx-player-control-wrap 在全高覆盖层下把 controlsBounds.top 误报为播放器顶部。
    const bottom = pageDocument.querySelector?.(".bpx-player-control-bottom") ?? null;
    const bottomBounds = bottom?.getBoundingClientRect?.();
    if (bottom && bottomBounds && bottomBounds.width > 0 && bottomBounds.height > 0) return bottom;
    return pageDocument.querySelector?.(".bpx-player-control-wrap") ?? null;
  }

  const geometry: BilibiliAdapterGeometry = createBilibiliAdapterGeometry({
    pageWindow,
    pageDocument,
    findVideo,
    getPlayerRoot,
    getOverlayMountTarget: getMountTarget,
    getControlsRoot: findControlsRoot
  });

  /** L1 原生选择：DOM 读写 + 原生变化回读；路由/播放器身份全部来自当前 route。 */
  const selection: BilibiliNativeSelection = createBilibiliNativeSelection({
    pageWindow,
    pageDocument,
    getContextKey: () => routeContext()?.contextKey ?? "",
    getTracks,
    getSiteLanguage: documentLanguage,
    getRecommendedTrackKey: () => recommendTrackKey(getTracks())
  });

  /** 局部观察负责播放器内部重建；文档观察只在根缺失 / 脱离时重新发现，覆盖整棵播放器替换。 */
  function observeVideos(onVideo: (video: HTMLVideoElement | null) => void): () => void {
    const MutationObserverClass = pageWindow.MutationObserver ?? globalThis.MutationObserver;
    if (typeof MutationObserverClass !== "function") return () => {};
    let observedRoot: Element | null = null;

    const emit = (): void => {
      const video = findVideo();
      const root = video ? getPlayerRoot() ?? video.parentElement : null;
      if (root !== observedRoot) {
        playerObserver?.disconnect();
        playerObserver = null;
        observedRoot = root;
        if (root) {
          playerObserver = new MutationObserverClass(emit);
          playerObserver.observe(root, { childList: true, subtree: true });
        }
      }
      if (video !== observedVideo) {
        observedVideo = video;
        onVideo(video);
      }
      selection.rebindDom();
      controls.rebind();
      geometry.syncTargets();
    };

    rootObserver = new MutationObserverClass(() => {
      if (!observedRoot || observedRoot.isConnected === false) emit();
    });
    rootObserver.observe(pageDocument.documentElement ?? pageDocument, { childList: true, subtree: true });
    emit();
    return () => {
      playerObserver?.disconnect();
      playerObserver = null;
      rootObserver?.disconnect();
      rootObserver = null;
      observedVideo = null;
    };
  }

  function bindPlayback(video: HTMLVideoElement, handlers: PlaybackHandlers = {}): () => void {
    if (!video) return () => {};
    const bindings: Array<[keyof PlaybackHandlers, () => void]> = [];
    for (const type of BILIBILI_PLAYBACK_EVENTS) {
      const handler = handlers[type];
      if (typeof handler === "function") bindings.push([type, handler]);
    }
    for (const [type, handler] of bindings) video.addEventListener(type, handler);
    const unbindFullscreen = bindFullscreenChange(pageDocument, handlers.fullscreenchange);
    return () => {
      for (const [type, handler] of bindings) video.removeEventListener(type, handler);
      unbindFullscreen();
    };
  }

  /** 只隐藏原生字幕渲染；永不切 Off，退出时完整撤销本扩展样式。 */
  function setNativeSubtitlesHidden(hidden: boolean): void {
    if (hidden && !nativeStyle) {
      nativeStyle = pageDocument.createElement("style");
      nativeStyle.id = "bilayer-bilibili-native-hide-style";
      nativeStyle.textContent = ".bpx-player-subtitle-wrap{visibility:hidden!important}";
      pageDocument.documentElement.append(nativeStyle);
    } else if (!hidden && nativeStyle) {
      nativeStyle.remove();
      nativeStyle = null;
    }
  }

  function rebindForReport(confirmContext: boolean): void {
    // 本报告的 contextKey 与当前 route 一致才允许把 DOM 读作本上下文的选择；
    // 换片后的第一份报告正是「新上下文的 DOM 已经可信」的证据。
    if (confirmContext) selection.confirmContext();
    selection.rebindDom();
    controls.rebind();
  }

  function dispose(): void {
    selection.dispose();
    controls.dispose();
    geometry.dispose();
    playerObserver?.disconnect();
    playerObserver = null;
    rootObserver?.disconnect();
    rootObserver = null;
    nativeStyle?.remove();
    nativeStyle = null;
  }

  return {
    controls,
    geometry,
    selection,
    findVideo,
    observeVideos,
    bindPlayback,
    setNativeSubtitlesHidden,
    isSupportedFullscreenTarget,
    rebindForReport,
    dispose
  };
}
