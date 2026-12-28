// [INPUT]: 依赖站点注册表、TED 的 Next 页面数据、tedSubtitles 与播放器几何观察器。
// [OUTPUT]: 导出 createTedAdapter，按演讲身份提供 L1 文本轨选择与轻量入口。
// [POS]: content/ 的 TED 播放会话边界。字幕读取与选轨留在隔离世界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { NativeSelectionEvent, NativeSelectionSnapshot } from "../runtimeTypes";
import { createBilibiliAdapterGeometry } from "./bilibiliGeometry";
import { bindFullscreenChange } from "./fullscreenMount";
import type { SiteAdapter, SiteTrackReport } from "./siteAdapter";
import type { SiteAdapterFactoryOptions } from "./siteAdapterRegistry";
import { readTedCues, readTedSource, readTedTracks, type TedTrack } from "./tedSubtitles";

interface TedOptions extends SiteAdapterFactoryOptions {
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
  fetcher?: typeof fetch;
}

export function createTedAdapter({
  registry, pageWindow = window, pageDocument = document, fetcher = globalThis.fetch,
}: TedOptions): SiteAdapter {
  let disposed = false;
  const reports = new Set<(report: SiteTrackReport) => void>();
  const selections = new Set<(event: NativeSelectionEvent) => void>();
  const cleanup = new Set<() => void>();
  let tracks = new Map<string, TedTrack>();
  let selected = "";
  let language = "";
  let revision = 0;
  let mediaId = "";
  let lifetime = new AbortController();
  let pending: Promise<boolean> | null = null;
  let slot: HTMLElement | null = null;
  let hiddenVideo: HTMLVideoElement | null = null;
  let hiddenStyle: HTMLStyleElement | null = null;
  let hideRequested = false;
  const readyTracks = new Set<string>();

  function mediaContext(url = pageWindow.location.href) {
    if (disposed) return null;
    const context = registry.siteForUrl(url);
    return context?.siteId === "ted" && context.active && context.isPlaybackPage ? context : null;
  }

  function findVideo() {
    if (!mediaContext()) return null;
    // TED 在正片前挂载两个隐藏的预载视频，逗号选择器按文档顺序命中。
    return pageDocument.querySelector<HTMLVideoElement>("main video#video")
      ?? pageDocument.querySelector<HTMLVideoElement>("#talk-player video, [data-testid='video-player'] video")
      ?? pageDocument.querySelector<HTMLVideoElement>("main video")
      ?? pageDocument.querySelector("video");
  }

  function fullscreenTarget(target: Element) {
    const video = findVideo();
    return !!video && target !== video && target.contains(video);
  }

  function player() {
    const full = pageDocument.fullscreenElement;
    if (full && fullscreenTarget(full)) return full;
    const video = findVideo();
    return video?.closest("media-player, .video-js, #talk-player, [data-testid='video-player']")
      ?? video?.parentElement ?? null;
  }

  const geometry = createBilibiliAdapterGeometry({
    pageWindow, pageDocument, findVideo, getPlayerRoot: player, getOverlayMountTarget: player,
    getControlsRoot: () => player()?.querySelector(".vjs-control-bar, media-controls, [role='toolbar']") ?? null,
  });

  function getMount() {
    const root = player();
    if (!root) return null;
    if (!slot) {
      slot = pageDocument.createElement("div");
      slot.style.cssText = "position:absolute;top:12px;right:12px;z-index:50;display:flex;align-items:center;height:36px";
    }
    if (slot.parentElement !== root) root.append(slot);
    return { host: slot, before: null };
  }

  function syncHidden() {
    const video = hideRequested && readyTracks.has(selected) && mediaId === mediaContext()?.mediaId ? findVideo() : null;
    if (hiddenVideo === video) return;
    hiddenVideo?.removeAttribute("data-bilayer-ted-hidden");
    hiddenStyle?.remove();
    hiddenVideo = video;
    hiddenStyle = null;
    if (!video) return;
    video.setAttribute("data-bilayer-ted-hidden", "");
    hiddenStyle = pageDocument.createElement("style");
    hiddenStyle.textContent = [
      "video[data-bilayer-ted-hidden]::cue {color:transparent!important;background:transparent!important;text-shadow:none!important}",
      ":is(.video-js,media-player,#talk-player):has(video[data-bilayer-ted-hidden]) :is(.vjs-text-track-display,media-captions) {visibility:hidden!important}",
    ].join("\n");
    pageDocument.head.append(hiddenStyle);
  }

  function clearPlayerContext() {
    lifetime.abort();
    lifetime = new AbortController();
    pending = null;
    tracks.clear();
    selected = language = mediaId = "";
    revision++;
    readyTracks.clear();
    hideRequested = false;
    syncHidden();
    slot?.remove();
    slot = null;
  }

  function snapshot(): NativeSelectionSnapshot {
    const current = mediaContext()?.contextKey ?? "";
    const ready = current === mediaId && !!selected && tracks.has(selected);
    const base = {
      contextKey: current, revision, audioLanguage: ready ? language : null,
      recommendedTrackKey: ready ? tracks.get(mediaId + ':' + language)?.track.key ?? null : null,
      siteLanguage: pageDocument.documentElement.lang || "en",
    };
    return ready ? { ...base, state: "selected", trackKey: selected } : { ...base, state: "unknown", trackKey: null };
  }

  function publishSelection() {
    revision++;
    const event = { snapshot: snapshot(), cause: "extension" as const };
    for (const listener of selections) listener(event);
  }

  function report(): SiteTrackReport {
    return {
      tracks: Array.from(tracks.values(), entry => entry.track), mediaId, contextKey: mediaId,
      playerApi: true, tracksComplete: true, tracksUnread: !tracks.size,
    };
  }

  function requestTracks({ force = false } = {}) {
    const context = mediaContext();
    if (!context) return false;
    if (mediaId && mediaId !== context.mediaId) clearPlayerContext();
    if (pending) return pending;
    if (tracks.size && !force) return true;
    mediaId = context.mediaId;
    const source = readTedSource(pageDocument.getElementById("__NEXT_DATA__")?.textContent ?? "", mediaId);
    if (!source) return false;
    const { signal } = lifetime;
    const current = () => !signal.aborted && source.mediaId === mediaContext()?.mediaId;
    pending = readTedTracks(source, fetcher, signal).then(entries => {
      if (!current()) return false;
      tracks = entries;
      language = source.language;
      if (!tracks.has(selected)) selected = tracks.get(mediaId + ':' + language)?.track.key ?? [...tracks.keys()][0]!;
      for (const listener of reports) listener(report());
      publishSelection();
      return true;
    }, () => {
      if (current()) {
        readyTracks.clear();
        syncHidden();
        tracks.clear();
        for (const listener of reports) listener(report());
        publishSelection();
      }
      return false;
    }).finally(() => { if (!signal.aborted) pending = null; });
    return pending;
  }

  function own(stop: () => void) {
    cleanup.add(stop);
    return () => { if (cleanup.delete(stop)) stop(); };
  }

  return {
    siteId: "ted", capabilities: "L1", mediaContext, findVideo, geometry, requestTracks, clearPlayerContext,
    injectBridge: async () => !disposed,
    getFullscreenTargetPredicate: () => fullscreenTarget,
    observePageData(listener) {
      reports.add(listener);
      if (tracks.size && mediaContext()?.mediaId === mediaId) listener(report());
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
        syncHidden();
        publishSelection();
        return { ok: true };
      },
    },
    async getSubtitleCues(track, { signal } = {}) {
      const entry = tracks.get(track.key);
      if (!entry || mediaId !== mediaContext()?.mediaId) throw new Error("TED track unavailable");
      signal?.throwIfAborted();
      const scope = lifetime.signal;
      const read = new AbortController();
      const abort = () => read.abort();
      scope.addEventListener("abort", abort);
      signal?.addEventListener("abort", abort);
      try {
        const cues = await readTedCues(entry, fetcher, read.signal);
        read.signal.throwIfAborted();
        if (mediaId !== mediaContext()?.mediaId || !cues.length) throw new Error("TED cues unavailable");
        readyTracks.add(track.key);
        syncHidden();
        return cues;
      } catch (error) {
        if (!read.signal.aborted) {
          readyTracks.delete(track.key);
          syncHidden();
        }
        throw error;
      } finally {
        scope.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
      }
    },
    setNativeSubtitlesHidden(hidden) { hideRequested = hidden; syncHidden(); },
    controls: {
      getMount, getAnchor: () => slot,
      observe(listener) { return geometry.observe(listener); },
    },
    observeVideos(listener) {
      let previous: HTMLVideoElement | null | undefined;
      let previousRoot: Element | null | undefined;
      const sync = () => {
        const video = findVideo();
        const root = player();
        if (previous === video && previousRoot === root && (!slot || slot.isConnected)) return;
        previous = video;
        previousRoot = root;
        if (slot && root && slot.parentElement !== root) root.append(slot);
        if (!root) { slot?.remove(); slot = null; }
        syncHidden();
        geometry.syncTargets();
        listener(video);
      };
      const observer = new pageWindow.MutationObserver(sync);
      observer.observe(pageDocument.documentElement, { childList: true, subtree: true });
      sync();
      return own(() => observer.disconnect());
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
      geometry.dispose();
      clearPlayerContext();
    },
  };
}
