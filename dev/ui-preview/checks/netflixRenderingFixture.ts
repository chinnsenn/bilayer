import { createNetflixAdapter } from "../../../extension/src/content/netflixAdapter";
import { createPlaybackState } from "../../../extension/src/content/playbackState";
import { createPlaybackSession } from "../../../extension/src/content/playbackSession";
import { createPlaybackView } from "../../../extension/src/content/playbackView";
import { createPromptArbiter } from "../../../extension/src/content/promptArbiter";
import { createSubtitleLoading } from "../../../extension/src/content/subtitleLoading";
import { createSubtitleStore } from "../../../extension/src/content/subtitleStore";
import { createSubtitleOverlay } from "../../../extension/src/content/overlay";
import { createContentSettings } from "../../../extension/src/settingsDefaults";
import type { SubtitleLoadingSessionPort } from "../../../extension/src/content/subtitleLoading";

export interface RenderingFixture {
  snapshot(): {
    rows: Array<{ role: string; text: string | null; fontSize: string; color: string; centerY: number; visibility: string }>;
    native: { visibility: string; opacity: string };
    hostVisibility: string;
    downloads: string[];
    firstTrack: string | null;
    secondSource: string;
    closed: boolean;
  };
  menu(open: boolean): void;
  swap(): void;
  gate(name: "enabled" | "siteEnabled" | "permissionGranted", value: boolean): void;
  dispose(): void;
}

export async function createRenderingFixture(): Promise<RenderingFixture> {
  // 与既有原生菜单夹具相同的关闭方式：面板留在 DOM 中，display:none。
  document.getElementById("bilayer-host")?.remove();
  document.getElementById("bilayer-native-hide-style")?.remove();
  document.body.replaceChildren();
  const player = document.createElement("div");
  player.className = "watch-video";
  player.style.cssText = "position:relative;width:960px;height:540px";
  const video = document.createElement("video");
  const native = document.createElement("div");
  native.className = "player-timedtext";
  native.textContent = "HOST DRAWING";
  native.style.cssText = "color:white;opacity:0.7;visibility:visible";
  const panel = document.createElement("div");
  panel.dataset.uia = "selector-audio-subtitle";
  panel.style.cssText = "display:none;width:600px;height:300px";
  player.append(video, native, panel);
  document.body.append(player);

  const raw = [
    { trackId: "ja", bcp47: "ja", displayName: "日本語 [CC]", trackType: "closedcaptions", url: "https://assets.nflxvideo.net/ja.vtt" },
    { trackId: "zh-Hant", bcp47: "zh-Hant", displayName: "繁體中文", trackType: "subtitle", url: "https://assets.nflxvideo.net/zh-Hant.vtt" },
  ];
  const bodies = ["原文の一行", "繁體中文原文"];
  const downloads: string[] = [];
  const context = { siteId: "netflix" as const, siteName: "Netflix", active: true, isPlaybackPage: true,
    mediaId: "netflix:fixture", watchId: "fixture", contextKey: "netflix:fixture", playbackUrl: location.href, url: location.href };
  const adapter = createNetflixAdapter({
    pageWindow: window, pageDocument: document,
    registry: { siteForUrl: () => context, allowsSubtitleUrl: (_page, url) => raw.some((track) => track.url === url) },
    runtime: { runtime: { sendMessage(message, callback) {
      if (!message || typeof message !== "object" || !("type" in message) || message.type !== "BILAYER_FETCH_SUBTITLE" || !("url" in message))
        throw new Error("A native second track must not call AI or other IO");
      const index = raw.findIndex((track) => track.url === message.url);
      if (index < 0) throw new Error("Unexpected subtitle source");
      downloads.push(raw[index]!.trackId);
      callback?.({ ok: true, status: 200, contentType: "text/vtt", text: `WEBVTT\n\n00:00:00.000 --> 00:00:30.000\n${bodies[index]}` });
    } } },
  });
  const state = createPlaybackState(createContentSettings({ primaryFontSize: 40, secondaryFontSize: 30,
    primaryCenterY: 40, secondaryCenterY: 70, primaryTextColor: "#FFFFFF", secondaryTextColor: "#E9C77A" }, "en"));
  state.session = createPlaybackSession(context, state.settings);
  state.session.secondOverride = { kind: "track", trackKey: "netflix:zh-Hant" };
  state.video = video;
  state.disposal.initialized = true;
  state.disposal.permissionGranted = true;
  // 只捕获这次生产构造创建的 closed root，随后恢复浏览器原方法。
  const capturedRoots = new WeakMap<Element, ShadowRoot>();
  let capturedHost: HTMLElement | null = null;
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) {
    const shadow = attachShadow.call(this, options);
    capturedHost = this as HTMLElement;
    capturedRoots.set(this, shadow);
    return shadow;
  };
  let overlay;
  let activeView: ReturnType<typeof createPlaybackView> | null = null;
  try {
    overlay = createSubtitleOverlay({
      coordinateSpace: adapter.geometry.coordinateSpace,
      getMountTarget: () => adapter.geometry.getMountTarget(),
      getMountFrame: () => adapter.geometry.getFrame().frame,
      onCueVisibilityChange: (visible) => activeView?.setOverlayCueVisible(visible),
    });
  }
  finally { Element.prototype.attachShadow = attachShadow; }
  overlay.applySettings(state.settings);
  const host = capturedHost!;
  // 测试读取真实 closed root：装置在 attachShadow 时捕获引用，仍保持生产 closed 模式。
  const root = capturedRoots.get(host)!;
  const translation = {
    secondLine() { throw new Error("Native second row must not consume AI text"); },
    isFailed: () => false, isPending: () => false, request: () => null, failure: () => null, consecutiveFailures: () => 0,
  };
  const annotation = { update() {}, clear() {}, decorate: <T>(cues: readonly T[] | null | undefined) => [...(cues ?? [])],
    requestFor: () => null, status: () => ({ enabled: false, count: 0, pending: 0, failed: 0, sessionEntries: 0 }) };
  const arbiter = createPromptArbiter({
    prompts: { update() {} },
    isActive: () => activeView?.active() ?? false,
    isDisposed: () => state.disposal.disposed,
    hasSession: () => state.session !== null,
    text: (key) => activeView?.text(key) ?? key,
    onTracksNoticeExpired: (mediaId) => { if (state.session?.mediaId === mediaId) activeView?.render(); },
  });
  const view = createPlaybackView({ state, adapter, overlay, prompts: { update() {} }, arbiter,
    getTranslation: () => translation, getAnnotation: () => annotation, getToggle: () => null,
    getColumn: () => ({ status: "unavailable", update() {}, dispose() {} }),
    getButton: () => ({ update() {}, refresh() {}, dispose() {} }), refreshTranslator() {}, openSettings() {},
    openReason: async () => { throw new Error("rendering fixture has no diagnostic navigation"); } });
  activeView = view;
  const store = createSubtitleStore(adapter);
  const sessionPort: SubtitleLoadingSessionPort = { dispatch() {}, action: async () => true, syncContext() {}, readSelection() {}, evaluateMissing() {} };
  const loading = createSubtitleLoading({ state, adapter, store, view, arbiter,
    translation: { sync() {}, clearSchedulers() {} }, session: sessionPort,
    openSubtitlePicker() { throw new Error("rendering fixture has no missing subtitle picker"); } });
  const stopSelection = adapter.nativeSelection.observe((event) => { state.session!.nativeSelection = event.snapshot; });
  const stopReports = adapter.observePageData((report) => loading.onReport(report));
  // 沿用预览的旧浏览器 lib 基线（不含 Promise.withResolvers），监听必须先于异步页面回包。
  const report = new Promise<void>((resolve) => window.addEventListener("message", () => resolve(), { once: true }));
  window.postMessage({ source: "bilayer-bridge", payload: { playerApi: true, movieId: "fixture", selectionKnown: true,
    activeTrack: raw[0], audioLanguage: "ja", siteLanguage: "ja", tracks: raw } }, location.origin);
  await report;
  await loading.refresh();
  view.controls();
  const stopGeometry = adapter.geometry.observe(() => { view.controls(); overlay.refreshLayout(); });
  overlay.mount();

  return {
    snapshot() {
      const rows = ["primary", "secondary"].map((role) => {
        const line = root.querySelector<HTMLElement>(`[data-role="${role}"] .line`)!;
        const style = getComputedStyle(line);
        const rect = line.getBoundingClientRect();
        return { role, text: line.textContent, fontSize: style.fontSize, color: style.color,
          centerY: (rect.top + rect.height / 2) / innerHeight * 100, visibility: style.visibility };
      });
      return { rows, native: { visibility: getComputedStyle(native).visibility, opacity: getComputedStyle(native).opacity },
        hostVisibility: host.isConnected ? getComputedStyle(host).visibility : "hidden", downloads, firstTrack: state.session!.nativeSelection.trackKey,
        secondSource: view.resolution().second.source.kind, closed: host.shadowRoot === null };
    },
    menu(open: boolean) { panel.style.display = open ? "block" : "none"; },
    swap() { state.session!.firstSubtitleOnTop = !state.session!.firstSubtitleOnTop; view.render(); },
    gate(name: "enabled" | "siteEnabled" | "permissionGranted", value: boolean) {
      if (name === "enabled") state.settings.enabled = value;
      else if (name === "siteEnabled") state.settings.sites.netflix = value;
      else state.disposal.permissionGranted = value;
      view.controls(); view.render();
    },
    dispose() { state.disposal.disposed = true; stopGeometry(); stopSelection(); stopReports(); store.clear();
      loading.clearTrackQueries(); loading.clearReportTimer(); adapter.dispose(); overlay.unmount(); },
  };
}

