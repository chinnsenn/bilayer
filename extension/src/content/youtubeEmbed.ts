// [INPUT]: 浏览器私有消息、帧内手势、YouTube 适配器、单帧授权与本地字幕偏好。
// [OUTPUT]: 提供单帧双语字幕、实时外观、局部开关与焦点帧状态快照。
// [POS]: 嵌入页独立组合根。字幕与轨道留在当前文档，后台只仲裁焦点与安装桥。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { optionalSiteSpecs, youtubeEmbedId } from "../siteRegistry";
import { createContentSettings } from "../settingsDefaults";
import { recommendedFirst, resolveSubtitles } from "../subtitleSourcePolicy";
import { createPlaybackSession } from "./playbackSession";
import { createYouTubeAdapter } from "./youtubeAdapter";
import { createSubtitleOverlay } from "./overlay";
import { createSubtitleStore } from "./subtitleStore";
import { activeAt } from "./playbackRendering";
import type { Cue, MediaContext, Track } from "../runtimeTypes";
import { STYLE_SUFFIXES, type ContentSettings } from "../settingsTypes";

const presentationKeys = [
  "translationOnly", "firstSubtitleOnTop",
  ...STYLE_SUFFIXES.flatMap(suffix => ["primary" + suffix, "secondary" + suffix]),
];

export function startYouTubeEmbed(api: typeof chrome) {
  // 增强隐私域名按需授权。动态注册与已打开页面补装可先后到达，同一文档只留一份实例。
  const scope = globalThis as typeof globalThis & { bilayerOptionalDispose?: () => void };
  if (scope.bilayerOptionalDispose) return { dispose: scope.bilayerOptionalDispose };
  scope.bilayerOptionalDispose = dispose;
  const optional = optionalSiteSpecs().some(site => site.matches.includes(location.origin + "/*"));
  let granted = true;
  let accessEpoch = 0;
  const token = crypto.randomUUID().replaceAll("-", "");
  let player: ReturnType<typeof mountPlayer> | undefined;
  let active = false;
  let revision = 0;
  let disposed = false;
  let suspended = false;

  function stop() {
    revision++;
    player?.dispose();
    player = undefined;
  }
  async function refresh() {
    stop();
    const current = revision;
    if (!active || disposed || suspended || !granted || !youtubeEmbedId(location.href)) return;
    const keys = Object.keys(createContentSettings({}, navigator.language));
    const raw = await api.storage.local.get(keys).catch(() => null);
    if (!raw || revision !== current) return;
    const settings = createContentSettings(raw, navigator.language);
    if (settings.enabled === true && settings.sites?.youtube === true) player = mountPlayer(api, settings);
  }
  // 其他站点授权变化也会广播。只有本帧许可真的改变才重建播放器。
  async function recheckAccess() {
    const current = ++accessEpoch;
    const access = await api.runtime.sendMessage({ type: "BILAYER_GET_CONTENT_SITE_ACCESS" }).catch(() => null);
    const next = access?.ok === true && access.granted === true;
    if (disposed || current !== accessEpoch || next === granted) return;
    granted = next;
    void refresh();
  }
  function claim(event: Event) {
    if (!event.isTrusted || disposed || suspended || active) return;
    if (event.type === "fullscreenchange" && !document.fullscreenElement) return;
    if (event.type === "play" && !(event.target instanceof HTMLVideoElement)) return;
    const videoId = youtubeEmbedId(location.href);
    if (!videoId) return;
    try {
      void api.runtime.sendMessage({ type: "BILAYER_FOCUS_YOUTUBE_EMBED", videoId, token }).catch(dispose);
    } catch { dispose(); }
  }
  function receive(message: unknown, sender: chrome.runtime.MessageSender, respond: (value: unknown) => void) {
    if (disposed || sender.id !== api.runtime.id || sender.tab || !message || typeof message !== "object" ||
        !("type" in message)) return false;
    if (message.type === "BILAYER_CONTENT_SITE_ACCESS_CHANGED" && optional) void recheckAccess();
    if (message.type === "BILAYER_YOUTUBE_EMBED_PROBE" && !suspended &&
        ("token" in message ? message.token === token : active)) respond(location.href);
    // 只有后台仲裁出的活动帧答复。地址只含受支持的嵌入路径，不带文章地址或查询参数。
    if (message.type === "BILAYER_GET_YOUTUBE_EMBED_STATE" && active && !suspended) {
      const videoId = youtubeEmbedId(location.href);
      if (videoId) respond({
        url: location.origin + "/embed/" + videoId,
        siteId: "youtube", mediaId: "youtube:" + videoId, contextKey: "youtube:" + videoId,
        ...(player?.snapshot(videoId) ?? { subtitleAvailability: "unknown" }),
      });
    }
    if (message.type === "BILAYER_YOUTUBE_EMBED_TARGET" && "token" in message) {
      const selected = message.token === token && !suspended;
      if (active !== selected) {
        active = selected;
        void refresh();
      }
      respond(true);
    }
    return false;
  }
  function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (!active || area !== "local") return;
    if (["enabled", "sites", "myLanguage", "secondSubtitle"].some(key => Object.hasOwn(changes, key))) {
      void refresh();
      return;
    }
    const keys = presentationKeys.filter(key => Object.hasOwn(changes, key));
    if (!keys.length) return;
    if (!player) void refresh();
    else player.applyPresentation(Object.fromEntries(keys.map(key => [key, changes[key].newValue])));
  }
  const events = ["play", "pointerdown", "keydown", "fullscreenchange"];
  function hide(event: PageTransitionEvent) {
    suspended = true;
    active = false;
    if (event.persisted) stop();
    else dispose();
  }
  function show(event: PageTransitionEvent) {
    suspended = false;
    if (event.persisted && document.querySelector("video")?.paused === false) claim(event);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    for (const type of events) document.removeEventListener(type, claim, true);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    api.runtime.onMessage.removeListener(receive);
    api.storage.onChanged.removeListener(changed);
    delete scope.bilayerOptionalDispose;
  }
  api.runtime.onMessage.addListener(receive);
  api.storage.onChanged.addListener(changed);
  for (const type of events) document.addEventListener(type, claim, true);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  return { dispose };
}

function mountPlayer(api: typeof chrome, settings: ContentSettings) {
  const adapter = createYouTubeAdapter({ runtime: api });
  adapter.setTranslationLanguage(settings.myLanguage);
  const store = createSubtitleStore(adapter);
  const overlay = createSubtitleOverlay({
    coordinateSpace: adapter.geometry.coordinateSpace,
    getMountTarget: () => adapter.geometry.getMountTarget(),
    getMountFrame: () => adapter.geometry.getFrame().frame,
    onCueVisibilityChange: visible => adapter.setNativeSubtitlesHidden(visible),
  });
  overlay.applySettings({ ...settings });
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ytp-button";
  toggle.title = "Bilayer";
  toggle.setAttribute("aria-label", "Bilayer");
  let visible = true;
  let epoch = 0;
  let disposed = false;
  let video: HTMLVideoElement | null = null;
  let media = youtubeEmbedId(location.href);
  let first: readonly Cue[] = [];
  let second: readonly Cue[] = [];
  let hasSecond = false;
  let reading = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let unbind = () => {};
  function controls() {
    const mount = adapter.controls.getMount();
    // 紧凑版嵌入播放器把右侧按钮放在 #movie_player 的同级控件层。
    const host = mount?.host ?? document.querySelector(".player-controls-top-right");
    if (!host || toggle.parentElement === host) return;
    toggle.className = mount ? "ytp-button" : "icon-button";
    host.insertBefore(toggle, mount ? mount.before : host.firstElementChild);
  }
  function render() {
    if (disposed) return;
    const showing = visible && video && first.length && media === youtubeEmbedId(location.href) &&
      !video.closest(".ad-showing,.ad-interrupting");
    if (!showing || !video) {
      overlay.render();
      return;
    }
    const time = video.currentTime * 1000;
    const translated = activeAt(second, time);
    const source = settings.translationOnly && translated.length ? [] : activeAt(first, time);
    const singleLine = settings.translationOnly || !hasSecond;
    overlay.render(settings.firstSubtitleOnTop ? { primaryCues: source, secondaryCues: translated, singleLine }
      : { primaryCues: translated, secondaryCues: source, singleLine });
  }
  function clear() {
    epoch++;
    clearTimeout(retry);
    reading = true;
    first = second = [];
    store.clear();
    adapter.clearPlayerContext?.();
    adapter.setNativeSubtitlesHidden(false);
    overlay.render();
  }
  function request(attempt = 0) {
    clearTimeout(retry);
    if (!visible || disposed || !media || !video) return;
    adapter.requestTracks({ force: true });
    if (attempt < 3) retry = setTimeout(() => request(attempt + 1), 2200);
    else retry = setTimeout(() => { reading = false; }, 2200);
  }
  function reset() {
    clear();
    media = youtubeEmbedId(location.href);
    request();
  }
  function syncToggle() {
    toggle.textContent = visible ? "Bi" : "–";
    toggle.setAttribute("aria-pressed", String(visible));
  }
  toggle.onclick = event => {
    if (!event.isTrusted) return;
    event.stopPropagation();
    visible = !visible;
    syncToggle();
    reset();
  };
  syncToggle();
  async function load(tracks: Track[]) {
    const context = adapter.mediaContext();
    if (!visible || !context || context.watchId !== media || !tracks.length) return;
    clearTimeout(retry);
    const generation = ++epoch;
    reading = true;
    try {
      await loadSelection(tracks, context, generation);
    } finally {
      if (generation === epoch) reading = false;
    }
  }
  async function loadSelection(tracks: Track[], context: MediaContext, generation: number) {
    const session = createPlaybackSession(context, settings);
    session.nativeSelection = await adapter.nativeSelection.read().catch(() => session.nativeSelection);
    const current = () => generation === epoch && media === youtubeEmbedId(location.href);
    if (!current()) return;
    const base = tracks.find(track => track.key === session.nativeSelection.trackKey) ?? recommendedFirst(tracks, session);
    if (!base) return;
    session.nativeSelection = { ...session.nativeSelection, state: "selected", trackKey: base.key };
    const { secondTrack } = resolveSubtitles(settings, session, tracks, false);
    const original = await store.load(base);
    if (!current()) return;
    first = original;
    second = [];
    hasSecond = !!secondTrack && secondTrack.key !== base.key;
    render();
    if (secondTrack && hasSecond) {
      const translation = await store.load(secondTrack);
      if (current()) { second = translation; render(); }
    }
  }
  function bind(next: HTMLVideoElement | null) {
    if (video === next) return;
    unbind();
    video = next;
    if (next) {
      overlay.mount();
      const release = adapter.bindPlayback(next, { timeupdate: render, seeked: render, fullscreenchange: render });
      next.addEventListener("emptied", reset);
      next.addEventListener("loadedmetadata", reset);
      unbind = () => {
        release();
        next.removeEventListener("emptied", reset);
        next.removeEventListener("loadedmetadata", reset);
      };
    }
    reset();
  }
  const release = [
    adapter.observePageData(report => {
      if (report.contextKey === "youtube:" + media) void load(report.tracks).catch(() => render());
    }),
    adapter.controls.observe(controls),
    adapter.geometry.observe(() => overlay.refreshLayout()),
    adapter.observeVideos(bind),
  ];
  controls();
  const timer = setInterval(() => {
    if (media !== youtubeEmbedId(location.href)) reset();
    if (!toggle.isConnected) controls();
  }, 300);
  function snapshot(videoId: string) {
    if (!visible) return { embedOff: true };
    if (media !== videoId || reading) return { subtitleAvailability: "unknown" };
    if (!first.length) return { subtitleAvailability: "none" };
    return {
      subtitleAvailability: "available",
      resolved: {
        first: { status: "ready" },
        second: { status: second.length ? "ready" : settings.secondSubtitle.kind === "off" ? "off" : "unavailable" },
      },
    };
  }
  function applyPresentation(patch: Record<string, unknown>) {
    settings = createContentSettings({ ...settings, ...patch }, navigator.language);
    overlay.applySettings({ ...settings });
    render();
  }
  return { snapshot, applyPresentation, dispose() {
    disposed = true;
    clearInterval(timer);
    clear();
    unbind();
    for (const remove of release) remove();
    toggle.remove();
    overlay.unmount();
    adapter.dispose();
  } };
}
