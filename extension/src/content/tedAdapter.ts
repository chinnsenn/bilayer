// [INPUT]: 依赖站点注册表、TED 的 Next 页面数据、tedSubtitles、tedPlayer 与播放器几何观察器。
// [OUTPUT]: 导出 createTedAdapter，按演讲身份提供 L1 文本轨选择、原生联动与 CC 原位接管。
// [POS]: content/ 的 TED 播放会话边界。隔离片头广告，按轨道读取状态交接字幕控件与正文。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { NativeSelectionEvent, NativeSelectionSnapshot } from "../runtimeTypes";
import { createBilibiliAdapterGeometry } from "./bilibiliGeometry";
import { bindFullscreenChange } from "./fullscreenMount";
import type { SiteAdapter, SiteTrackReport } from "./siteAdapter";
import type { SiteAdapterFactoryOptions } from "./siteAdapterFactory";
import { TED_CONTROLS_BEHAVIOR, observeTedSubtitleMenu, tedControlAnchor, tedControlBar, tedSubtitlePreference } from "./tedPlayer";
import { fetchTedSource, readTedCues, readTedSource, readTedTracks, type TedTrack } from "./tedSubtitles";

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
  let talkPage: { mediaId: string; source: Awaited<ReturnType<typeof fetchTedSource>> } | null = null;
  const controlsListeners = new Set<() => void>();
  let hiddenVideo: HTMLVideoElement | null = null;
  let hiddenStyle: HTMLStyleElement | null = null;
  let hideRequested = false;
  const cueStates = new Map<string, "ready" | "failed">();

  function mediaContext(url = pageWindow.location.href) {
    if (disposed) return null;
    const context = registry.siteForUrl(url);
    return context?.siteId === "ted" && context.active && context.isPlaybackPage ? context : null;
  }

  const talkVideo = () => pageDocument.querySelector<HTMLVideoElement>("main video#video");

  function findVideo() {
    if (!mediaContext()) return null;
    // 片头广告隐藏正片。此时回退选择器会命中广告或预载视频。
    const talk = talkVideo();
    if (talk) return talk.style?.visibility === "hidden" ? null : talk;
    return pageDocument.querySelector<HTMLVideoElement>("#talk-player video, [data-testid='video-player'] video")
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
    return video?.closest("media-controller, media-player, .video-js, #talk-player, [data-testid='video-player']")
      ?? video?.parentElement ?? null;
  }

  const controlBar = () => tedControlBar(player());
  const getAnchor = () => tedControlAnchor(controlBar());
  const geometry = createBilibiliAdapterGeometry({
    pageWindow, pageDocument, findVideo, getPlayerRoot: player, getOverlayMountTarget: player,
    getControlsRoot: controlBar,
  });

  function getMount() {
    // 清单可选即可打开菜单。当前轨读取失败时，把 CC 还给站点。
    if (!tracks.has(selected) || mediaId !== mediaContext()?.mediaId || cueStates.get(selected) === "failed") return null;
    const host = controlBar();
    return host ? { host, before: tedControlAnchor(host) } : null;
  }

  function syncHidden() {
    const video = hideRequested && cueStates.get(selected) === "ready" && mediaId === mediaContext()?.mediaId ? findVideo() : null;
    if (hiddenVideo === video) return;
    hiddenVideo?.removeAttribute("data-bilayer-ted-hidden");
    hiddenStyle?.remove();
    hiddenVideo = video;
    hiddenStyle = null;
    if (!video) return;
    video.setAttribute("data-bilayer-ted-hidden", "");
    hiddenStyle = pageDocument.createElement("style");
    hiddenStyle.textContent = [
      "media-controller > video[data-bilayer-ted-hidden] ~ #subtitles-container {visibility:hidden!important}",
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
    cueStates.clear();
    hideRequested = false;
    syncHidden();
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

  function publishSelection(cause: NativeSelectionEvent["cause"] = "extension") {
    revision++;
    const event = { snapshot: snapshot(), cause };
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
    const talk = context.mediaId;
    mediaId = talk;
    if (force) talkPage = null;
    // 站内换片不会更新 __NEXT_DATA__，它始终描述首次打开的页面。数据对不上时改读这场演讲自己的页面。
    const inline = readTedSource(pageDocument.getElementById("__NEXT_DATA__")?.textContent ?? "", talk);
    const known = inline === undefined && talkPage?.mediaId === talk ? talkPage.source : inline;
    if (known === null || (!known && pageDocument.readyState === "loading")) return false;
    const { signal } = lifetime;
    const current = () => !signal.aborted && talk === mediaContext()?.mediaId;
    const load = async () => {
      const source = known ?? await fetchTedSource(talk, fetcher, signal);
      if (!known) talkPage = { mediaId: talk, source };
      if (!source) throw new Error("TED talk data unavailable");
      return { source, entries: await readTedTracks(source, fetcher, signal) };
    };
    pending = load().then(({ source, entries }) => {
      if (!current()) return false;
      tracks = entries;
      language = source.language;
      if (!tracks.has(selected)) {
        const preference = tedSubtitlePreference(pageWindow);
        const preferred = preference ? tracks.get(mediaId + ":" + preference) : undefined;
        selected = preferred?.track.key
          ?? tracks.get(mediaId + ":" + language)?.track.key ?? [...tracks.keys()][0]!;
      }
      syncHidden();
      for (const listener of reports) listener(report());
      publishSelection();
      return true;
    }, () => {
      if (current()) {
        cueStates.clear();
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
        cueStates.set(track.key, "ready");
        syncHidden();
        return cues;
      } catch (error) {
        if (!read.signal.aborted) {
          cueStates.set(track.key, "failed");
          syncHidden();
        }
        throw error;
      } finally {
        scope.removeEventListener("abort", abort);
        signal?.removeEventListener("abort", abort);
      }
    },
    setNativeSubtitlesHidden(hidden) { hideRequested = hidden; syncHidden(); },
    controlsBehavior: TED_CONTROLS_BEHAVIOR,
    controls: {
      getMount, getAnchor,
      observe(listener) {
        controlsListeners.add(listener);
        const stop = geometry.observe(listener);
        return own(() => { controlsListeners.delete(listener); stop(); });
      },
    },
    subtitleToggle: {
      bind({ onToggleVisibility }) {
        let active = false;
        let visible = true;
        const stop = observeTedSubtitleMenu(pageDocument, getAnchor, label => {
          if (!mediaId || mediaId !== mediaContext()?.mediaId) return;
          if (label) {
            const matches = [...tracks.values()].filter(entry => entry.track.label === label);
            if (matches.length !== 1) return;
            const key = matches[0]!.track.key;
            if (key !== selected) {
              selected = key;
              syncHidden();
              publishSelection("external");
            }
          }
          if (active && visible !== Boolean(label)) onToggleVisibility();
        });
        return {
          update(state) { active = state.active; visible = state.visible; },
          dispose: own(stop),
        };
      },
    },
    observeVideos(listener) {
      let previous: HTMLVideoElement | null | undefined;
      let previousRoot: Element | null | undefined;
      let previousBar: Element | null = null;
      let previousAnchor: Element | null = null;
      let observedTalk: HTMLVideoElement | null = null;
      const sync = (mutations: MutationRecord[] = []) => {
        const talk = talkVideo();
        if (observedTalk !== talk) {
          visibility.disconnect();
          observedTalk = talk;
          if (talk) visibility.observe(talk, { attributes: true, attributeFilter: ["style"] });
        }
        const video = findVideo();
        const root = player();
        const bar = tedControlBar(root);
        const anchor = tedControlAnchor(bar);
        const mediaChanged = previous !== video || previousRoot !== root;
        // 站点也会复用同一行和 CC 节点，只替换或重排中间的子节点。
        if (!mediaChanged && previousBar === bar && previousAnchor === anchor &&
          !mutations.some(record => record.target === bar)) return;
        previous = video;
        previousRoot = root;
        previousBar = bar;
        previousAnchor = anchor;
        syncHidden();
        geometry.syncTargets();
        for (const refresh of controlsListeners) refresh();
        if (mediaChanged) listener(video);
      };
      const visibility = new pageWindow.MutationObserver(sync);
      const observer = new pageWindow.MutationObserver(sync);
      observer.observe(pageDocument.documentElement, { childList: true, subtree: true });
      sync();
      return own(() => { observer.disconnect(); visibility.disconnect(); });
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
