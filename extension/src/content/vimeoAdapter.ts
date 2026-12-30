// [INPUT]: 依赖站点注册表、Vimeo 播放器 DOM、vimeoSubtitles 与播放器几何观察器。
// [OUTPUT]: 提供 createVimeoAdapter，连接 L1 选轨、字幕正文和 CC 控件。
// [POS]: 独立页与嵌入帧共享的 Vimeo 播放器边界。播放报错时交还控件并撤销读轨。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { NativeSelectionEvent, NativeSelectionSnapshot } from "../runtimeTypes";
import { createBilibiliAdapterGeometry } from "./bilibiliGeometry";
import { bindFullscreenChange } from "./fullscreenMount";
import type { SiteAdapter, SiteTrackReport } from "./siteAdapter";
import type { SiteAdapterFactoryOptions } from "./siteAdapterRegistry";
import { readVimeoCues, readVimeoTracks, type VimeoTrack } from "./vimeoSubtitles";

const CC = 'button[data-cc-button="true"]';
const SLOT = "[data-bilayer-player-settings]";
const HIDDEN = "data-bilayer-vimeo-hidden";

interface VimeoOptions extends Pick<SiteAdapterFactoryOptions, "registry"> {
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
}

export function createVimeoAdapter({
  registry, pageWindow = window, pageDocument = document,
}: VimeoOptions): Extract<SiteAdapter, { capabilities: "L1" }> {
  const reports = new Set<(report: SiteTrackReport) => void>();
  const selections = new Set<(event: NativeSelectionEvent) => void>();
  const controls = new Set<() => void>();
  const cleanup = new Set<() => void>();
  const cueStates = new Map<string, "ready" | "failed">();
  let tracks = new Map<string, VimeoTrack>();
  let mediaId = "";
  let selected = "";
  let recommended = "";
  let revision = 0;
  let lifetime = new AbortController();
  let disposed = false;
  let hideRequested = false;
  let hiddenVideo: HTMLVideoElement | null = null;
  let style: HTMLStyleElement | null = null;

  function mediaContext(url = pageWindow.location.href) {
    if (disposed) return null;
    const context = registry.siteForUrl(url);
    return context?.siteId === "vimeo" && context.active && context.isPlaybackPage ? context : null;
  }
  const root = () =>
    pageDocument.querySelector("#player.player")
    ?? pageDocument.querySelector('[data-testid="vh-player-container"] .player')
    ?? pageDocument.querySelector(".player.js-player")
    ?? pageDocument.querySelector(".player:has(.vp-video-wrapper video)")
    ?? null;
  function findVideo() {
    const player = mediaContext() ? root() : null;
    if (!player || player.querySelector('[role="alert"][data-overlay="true"]')) return null;
    return player.querySelector<HTMLVideoElement>(".vp-video-wrapper video");
  }
  const bar = () => root()?.querySelector(".vp-controls[data-control-bar]") ?? null;
  const getAnchor = () => bar()?.querySelector(CC) ?? null;
  const fullscreenTarget = (element: Element) => {
    const video = findVideo();
    return !!video && element !== video && element.contains(video);
  };
  function mountTarget() {
    const full = pageDocument.fullscreenElement;
    return full && fullscreenTarget(full) ? full : root();
  }
  const geometry = createBilibiliAdapterGeometry({
    pageWindow, pageDocument, findVideo, getPlayerRoot: root, getOverlayMountTarget: mountTarget, getControlsRoot: bar,
  });

  function syncHidden() {
    const video = hideRequested && cueStates.get(selected) === "ready" && mediaId === mediaContext()?.mediaId ? findVideo() : null;
    if (hiddenVideo === video) return;
    hiddenVideo?.removeAttribute(HIDDEN);
    style?.remove();
    hiddenVideo = video;
    style = null;
    if (!video) return;
    video.setAttribute(HIDDEN, "");
    style = pageDocument.createElement("style");
    style.textContent = ".player:has(video[" + HIDDEN + "]) .vp-captions{visibility:hidden!important}" +
      "video[" + HIDDEN + "]::cue{color:transparent!important;background:transparent!important;text-shadow:none!important}";
    pageDocument.head.append(style);
  }
  function refreshControls() {
    for (const listener of controls) listener();
  }
  function resetReads() {
    lifetime.abort();
    lifetime = new AbortController();
    cueStates.clear();
  }
  function clearPlayerContext() {
    resetReads();
    tracks.clear();
    mediaId = selected = recommended = "";
    hideRequested = false;
    revision++;
    syncHidden();
    refreshControls();
  }

  function snapshot(): NativeSelectionSnapshot {
    const contextKey = mediaContext()?.contextKey ?? "";
    const current = contextKey === mediaId && tracks.has(selected);
    const base = {
      revision, contextKey, siteLanguage: pageDocument.documentElement.lang || "en",
      audioLanguage: null, recommendedTrackKey: current ? recommended : null,
    };
    return current ? { ...base, state: "selected", trackKey: selected } : { ...base, state: "unknown", trackKey: null };
  }
  function publishSelection() {
    revision++;
    syncHidden();
    for (const listener of selections) listener({ snapshot: snapshot(), cause: "extension" });
    refreshControls();
  }
  function report(contextChanged = false): SiteTrackReport {
    return {
      mediaId, contextKey: mediaId, contextChanged, tracks: Array.from(tracks.values(), entry => entry.track),
      playerApi: true, tracksComplete: true, tracksUnread: !tracks.size,
    };
  }
  function requestTracks({ force = false } = {}) {
    const context = mediaContext();
    if (mediaId && context?.mediaId !== mediaId) clearPlayerContext();
    if (!context) return false;
    const video = findVideo();
    const next = video ? readVimeoTracks(video, context.mediaId) : new Map<string, VimeoTrack>();
    if (!force && tracks.size === next.size && [...next].every(([key, entry]) => {
      const previous = tracks.get(key);
      return previous?.src === entry.src && previous.track.label === entry.track.label &&
        previous.track.language === entry.track.language;
    })) return !!next.size;
    if (!next.size && !tracks.size) return false;
    const replaced = [...tracks].some(([key, entry]) => next.get(key)?.src !== entry.src);
    if (replaced) resetReads();
    mediaId = context.mediaId;
    tracks = next;
    const entries = [...tracks.values()];
    recommended = (entries.find(entry => entry.active) ?? entries.find(entry => entry.track.language === "en")
      ?? entries[0])?.track.key ?? "";
    if (!tracks.has(selected)) selected = recommended;
    for (const listener of reports) listener(report(replaced));
    publishSelection();
    return !!tracks.size;
  }

  function own(stop: () => void) {
    cleanup.add(stop);
    return () => { if (cleanup.delete(stop)) stop(); };
  }
  return {
    siteId: "vimeo", capabilities: "L1", mediaContext, findVideo, geometry, requestTracks, clearPlayerContext,
    injectBridge: async () => !disposed,
    getFullscreenTargetPredicate: () => fullscreenTarget,
    observePageData(listener) {
      reports.add(listener);
      if (tracks.size && mediaId === mediaContext()?.mediaId) listener(report());
      return () => reports.delete(listener);
    },
    nativeSelection: {
      read: async () => snapshot(),
      observe(listener) {
        selections.add(listener);
        listener({ snapshot: snapshot(), cause: "extension" });
        return () => selections.delete(listener);
      },
      async select(key, { signal }) {
        if (signal.aborted) return { ok: false, reason: "aborted" };
        if (mediaId !== mediaContext()?.mediaId) return { ok: false, reason: "context_changed" };
        if (!tracks.has(key)) return { ok: false, reason: "track_unavailable" };
        selected = key;
        publishSelection();
        return { ok: true };
      },
    },
    async getSubtitleCues(track, { signal } = {}) {
      const entry = tracks.get(track.key);
      if (!entry || mediaId !== mediaContext()?.mediaId) throw new Error("Vimeo track unavailable");
      signal?.throwIfAborted();
      const scope = lifetime.signal;
      const read = new AbortController();
      const abort = () => read.abort();
      scope.addEventListener("abort", abort);
      signal?.addEventListener("abort", abort);
      const current = () => !read.signal.aborted && mediaId === mediaContext()?.mediaId && tracks.has(track.key);
      try {
        const cues = await readVimeoCues(pageDocument, entry, read.signal);
        if (!current()) throw new Error("Vimeo context changed");
        cueStates.set(track.key, "ready");
        return cues;
      } catch (error) {
        if (current()) cueStates.set(track.key, "failed");
        throw error;
      } finally {
        scope.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
        syncHidden();
        refreshControls();
      }
    },
    setNativeSubtitlesHidden(hidden) { hideRequested = hidden; syncHidden(); },
    controlsBehavior: {
      keepButtonWithNativeMenu: true, pinBeforeAnchor: true, omitSlotMargin: true,
      hideNativeStyle: SLOT + " + " + CC + "{display:none!important}" +
        ".vp-controls " + SLOT + "{width:100%!important;min-height:0!important;height:100%!important}" +
        ".vp-controls " + SLOT + " button{width:100%!important;min-width:0!important;padding:0!important}",
    },
    controls: {
      getAnchor,
      getMount() {
        if (!selected || mediaId !== mediaContext()?.mediaId || cueStates.get(selected) === "failed" || !findVideo()) return null;
        const before = getAnchor();
        return before?.parentElement ? { host: before.parentElement, before } : null;
      },
      observe(listener) {
        controls.add(listener);
        const stop = geometry.observe(listener);
        return own(() => { controls.delete(listener); stop(); });
      },
    },
    observeVideos(listener) {
      let previous: HTMLVideoElement | null | undefined;
      let anchor: Element | null = null;
      const trackObserver = new pageWindow.MutationObserver(() => requestTracks());
      const sync = (records: MutationRecord[] = []) => {
        const video = findVideo();
        const button = getAnchor();
        const changed = previous !== video;
        if (!changed && button === anchor && !records.some(record => record.target === button?.parentElement)) return;
        previous = video;
        anchor = button;
        if (changed) {
          trackObserver.disconnect();
          if (video) trackObserver.observe(video, {
            childList: true, subtree: true, attributes: true, attributeFilter: ["src", "id", "label", "kind", "srclang"],
          });
          listener(video);
          requestTracks();
        }
        syncHidden();
        geometry.syncTargets();
        refreshControls();
      };
      const observer = new pageWindow.MutationObserver(sync);
      observer.observe(pageDocument.documentElement ?? pageDocument, {
        childList: true, subtree: true, attributes: true, attributeFilter: ["role", "data-overlay"],
      });
      sync();
      return own(() => { observer.disconnect(); trackObserver.disconnect(); });
    },
    bindPlayback(video, handlers = {}) {
      const events = ["timeupdate", "seeked", "ratechange", "play", "pause"] as const;
      for (const event of events) if (handlers[event]) video.addEventListener(event, handlers[event]!);
      const unbind = bindFullscreenChange(pageDocument, handlers.fullscreenchange);
      return own(() => {
        for (const event of events) if (handlers[event]) video.removeEventListener(event, handlers[event]!);
        unbind();
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const stop of cleanup) stop();
      cleanup.clear();
      reports.clear();
      selections.clear();
      controls.clear();
      geometry.dispose();
      clearPlayerContext();
    },
  };
}
