// [INPUT]: 依赖后台帧授权、本地偏好、Vimeo 适配器与共享字幕组件。
// [OUTPUT]: 提供 startVimeoEmbed，装配帧内选轨、字幕渲染与撤权清理。
// [POS]: content/ 的 Vimeo 嵌入入口。帧内缓存跟随播放器轨道失效。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PlayerMenuAction } from "../../../ui/src/contracts/playerMenu";
import { contentEnglishFallback } from "../contentEnglishFallback";
import { translator as uiTranslator } from "../i18n";
import type { Cue, Track } from "../runtimeTypes";
import { createContentSettings } from "../settingsDefaults";
import { STYLE_SUFFIXES, type ContentSettings } from "../settingsTypes";
import * as registry from "../siteRegistry";
import { resolveSubtitles } from "../subtitleSourcePolicy";
import { nativeSubtitleShouldHide } from "./nativeSubtitleVisibility";
import { createSubtitleOverlay } from "./overlay";
import { activeAt } from "./playbackRendering";
import { createPlaybackSession, reducePlaybackSession } from "./playbackSession";
import { playerPresentation } from "./playerPresentation";
import { createPlayerSettingsButton } from "./playerSettingsButton";
import { createSubtitleStore } from "./subtitleStore";
import { createVimeoAdapter } from "./vimeoAdapter";

const frameKeys = [
  "enabled", "sites", "uiLanguage", "myLanguage", "secondSubtitle", "translationOnly", "firstSubtitleOnTop",
  ...STYLE_SUFFIXES.flatMap(suffix => ["primary" + suffix, "secondary" + suffix]),
];

export function startVimeoEmbed(api: typeof chrome) {
  const scope = globalThis as typeof globalThis & { bilayerOptionalDispose?: () => void };
  if (scope.bilayerOptionalDispose) return { dispose: scope.bilayerOptionalDispose };
  scope.bilayerOptionalDispose = dispose;
  let player: ReturnType<typeof mountPlayer>;
  let epoch = 0;
  let disposed = false;
  let suspended = false;
  function stop() {
    epoch++;
    player?.dispose();
    player = undefined;
  }
  async function refresh() {
    if (disposed || suspended) return;
    const version = ++epoch;
    try {
      const access = await api.runtime.sendMessage({ type: "BILAYER_GET_CONTENT_SITE_ACCESS" });
      if (version !== epoch) return;
      if (access?.ok !== true || access.granted !== true) return stop();
      const raw = await api.storage.local.get(frameKeys);
      if (version !== epoch) return;
      const settings = createContentSettings(raw, navigator.language);
      if (!settings.enabled || !settings.sites.vimeo) return stop();
      settings.secondSubtitle = { kind: settings.secondSubtitle.kind === "off" ? "off" : "native" };
      uiTranslator.setFallback(contentEnglishFallback);
      await uiTranslator.initialize(api, {
        preference: settings.uiLanguage,
        resources: async locale => {
          if (locale === "en") return { ...contentEnglishFallback };
          const reply = await api.runtime.sendMessage({ type: "BILAYER_GET_CONTENT_LOCALE", locale });
          return reply?.ok === true && reply.bundle ? reply.bundle : null;
        },
      });
      if (version !== epoch) return;
      if (player) player.apply(settings);
      else player = mountPlayer(api, settings);
    } catch {
      if (version === epoch) stop();
    }
  }
  function permission(message: unknown, sender: chrome.runtime.MessageSender) {
    if (sender.id === api.runtime.id && !sender.tab && message && typeof message === "object"
      && "type" in message && message.type === "BILAYER_CONTENT_SITE_ACCESS_CHANGED") void refresh();
  }
  function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area !== "local" || !frameKeys.some(key => key in changes)) return;
    const sites = changes.sites?.newValue;
    if (changes.enabled?.newValue === false ||
        (changes.sites && !(sites && typeof sites === "object" && "vimeo" in sites && sites.vimeo === true))) stop();
    void refresh();
  }
  function hide() { suspended = true; stop(); }
  function show() { if (suspended) { suspended = false; void refresh(); } }
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    api.runtime.onMessage.removeListener(permission);
    api.storage.onChanged.removeListener(changed);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    delete scope.bilayerOptionalDispose;
  }
  api.runtime.onMessage.addListener(permission);
  api.storage.onChanged.addListener(changed);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  void refresh();
  return { dispose };
}

function mountPlayer(api: typeof chrome, settings: ContentSettings) {
  const adapter = createVimeoAdapter({ registry });
  const context = adapter.mediaContext();
  if (!context) { adapter.dispose(); return; }
  const store = createSubtitleStore(adapter);
  const lifetime = new AbortController();
  let session = createPlaybackSession(context, settings);
  let tracks: Track[] = [];
  let video: HTMLVideoElement | null = null;
  let unbind = () => {};
  let first: readonly Cue[] = [];
  let second: readonly Cue[] = [];
  let hasSecond = false;
  let errors: Record<string, string> = {};
  let epoch = 0;
  let hasActiveCue = false;
  const current = () => !lifetime.signal.aborted && adapter.mediaContext()?.contextKey === session.contextKey;
  const resolve = () => resolveSubtitles(settings, session, tracks, false);
  function syncNative() {
    adapter.setNativeSubtitlesHidden(nativeSubtitleShouldHide({
      active: current() && !!video && !!first.length, nativeOff: false,
      subtitlesVisible: session.subtitlesVisible, hasActiveCue,
    }));
  }
  const overlay = createSubtitleOverlay({
    coordinateSpace: adapter.geometry.coordinateSpace,
    getMountTarget: () => adapter.geometry.getMountTarget(),
    getMountFrame: () => adapter.geometry.getFrame().frame,
    onCueVisibilityChange(visible) { hasActiveCue = visible; syncNative(); },
  });
  overlay.applySettings({ ...settings });
  const button = createPlayerSettingsButton({
    adapter, iconUrl: api.runtime.getURL("icons/icon-128.png"), openSettings: async () => false,
    getState: () => ({ ...playerPresentation(settings, session, tracks, resolve(), {
      siteId: "vimeo", configured: false, nativeMenuStatus: "unavailable",
      availability: tracks.length ? "available" : "unknown", loadErrors: errors,
    }), nativeOnly: true }),
    onAction,
  });
  function render() {
    if (!video || !current() || !session.subtitlesVisible || !first.length) overlay.render();
    else {
      const time = video.currentTime * 1000 + session.timingOffsetMs;
      const translated = activeAt(second, time);
      const source = session.translationOnly && translated.length ? [] : activeAt(first, time);
      const singleLine = session.translationOnly || !hasSecond;
      overlay.render(session.firstSubtitleOnTop ? { primaryCues: source, secondaryCues: translated, singleLine }
        : { primaryCues: translated, secondaryCues: source, singleLine });
    }
    syncNative();
  }
  function load() {
    const version = ++epoch;
    const { firstTrack, secondTrack } = resolve();
    first = second = [];
    hasSecond = !!secondTrack && secondTrack.key !== firstTrack?.key;
    errors = {};
    render();
    button.update();
    if (!firstTrack || !current()) return;
    async function read(which: "first" | "second", track: Track) {
      try {
        const cues = await store.load(track);
        if (version !== epoch || !current()) return;
        if (which === "first") first = cues;
        else second = cues;
      } catch {
        if (version !== epoch || !current()) return;
        errors[which] = "bodyFailed";
      }
      render();
      button.update();
    }
    void read("first", firstTrack);
    if (secondTrack && hasSecond) void read("second", secondTrack);
  }
  async function onAction(action: PlayerMenuAction) {
    if (!current()) return false;
    switch (action.type) {
      case "firstSubtitle":
        return (await adapter.nativeSelection.select(action.trackKey, { signal: lifetime.signal })).ok;
      case "secondSubtitle":
        if (action.value.kind === "ai" || action.value.kind === "auto") return false;
        if (action.value.kind === "track") {
          const key = action.value.trackKey;
          if (!tracks.some(track => track.key === key) || key === resolve().firstTrack?.key) return false;
        }
        session = reducePlaybackSession(session, action)!;
        load();
        return true;
      case "swap": case "translationOnly": case "visibility": case "timingOffset":
        session = reducePlaybackSession(session, action)!;
        render();
        button.update();
        return true;
      case "reload":
        store.clear();
        adapter.requestTracks({ force: true });
        return true;
      default: return false;
    }
  }
  const languageChanged = () => button.update();
  uiTranslator.instance.on("languageChanged", languageChanged);
  const release = [
    adapter.observePageData(report => {
      if (report.contextKey !== session.contextKey) return;
      if (report.contextChanged) store.clear();
      tracks = report.tracks;
    }),
    adapter.nativeSelection.observe(event => {
      const next = reducePlaybackSession(session, { type: "selection", event, observedAt: Date.now() });
      if (!next || next === session) return;
      session = next;
      load();
    }),
    adapter.geometry.observe(() => overlay.refreshLayout()),
    adapter.observeVideos(next => {
      unbind();
      video = next;
      if (video) {
        overlay.mount();
        unbind = adapter.bindPlayback(video, { timeupdate: render, seeked: render, fullscreenchange: render });
      }
      render();
    }),
  ];
  return {
    apply(next: ContentSettings) {
      if (settings.firstSubtitleOnTop !== next.firstSubtitleOnTop) session.firstSubtitleOnTop = next.firstSubtitleOnTop;
      if (settings.translationOnly !== next.translationOnly) session.translationOnly = next.translationOnly;
      const reload = settings.myLanguage !== next.myLanguage || settings.secondSubtitle.kind !== next.secondSubtitle.kind;
      settings = next;
      overlay.applySettings({ ...settings });
      if (reload) load();
      else { render(); button.update(); }
    },
    dispose() {
      lifetime.abort();
      epoch++;
      uiTranslator.instance.off("languageChanged", languageChanged);
      unbind();
      for (const stop of release) stop();
      store.clear();
      button.dispose();
      overlay.unmount();
      adapter.dispose();
    },
  };
}
