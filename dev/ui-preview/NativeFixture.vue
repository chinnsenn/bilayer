<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { createNetflixDom } from "../../extension/src/content/netflixDom";
import { createNetflixMenu } from "../../extension/src/content/netflixNativeMenu";
import { createSecondarySubtitleColumn } from "../../extension/src/content/secondarySubtitleColumn";
import { createPlayerSettingsButton } from "../../extension/src/content/playerSettingsButton";
import playerIconUrl from "../../extension/icons/icon-128.png?url";
import { createYouTubeAdapter } from "../../extension/src/content/youtubeAdapter";
import { createBilibiliControls } from "../../extension/src/content/bilibiliControls";
import { createBilibiliNativeSelection } from "../../extension/src/content/bilibiliNativeSelection";
import { createPlayerPrompts } from "../../extension/src/content/playerPrompts";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { createPlaybackSession, reducePlaybackSession } from "../../extension/src/content/playbackSession";
import { resolveSubtitles } from "../../extension/src/subtitleSourcePolicy";
import { playerPresentation } from "../../extension/src/content/playerPresentation";
import type { SiteAdapter } from "../../extension/src/content/siteAdapter";
import type { MediaContext, NativeSelectionSnapshot, Track } from "../../extension/src/runtimeTypes";
import type { PlaybackSession } from "../../extension/src/settingsTypes";
import type { PlayerMenuAction, PlayerMenuState } from "../../ui/src/contracts/playerMenu";
import { language } from "./fixtures";
import { previewTranslator } from "./locale";

type Site = "netflix" | "youtube" | "bilibili";
const params = new URLSearchParams(location.search);
const site = (["netflix", "youtube", "bilibili"] as const).includes(params.get("site") as Site)
  ? (params.get("site") as Site)
  : "netflix";
const frame = params.get("frame") === "bright" ? "bright" : "dark";
const narrow = params.get("size") === "narrow";
const shortYouTubeTracks = site === "youtube" && params.get("tracks") !== "long";
const open = params.get("native") !== "0";
const noCC = params.get("noCC") === "1";
const gear = params.get("gear") === "1";
const notice = params.get("notice") === "1";
const phase = params.get("phase") === "5" ? "5" : "4";
// 注入失败夹具：原生列缺少可复制的勾选样本，生产菜单层必须报 unavailable 并回到 glyph 回退。
const injected = params.get("injected") !== "0";
const wide = narrow ? { width: 360, height: 520 } : { width: 1100, height: 650 };
const host = language === "zh_CN" ? { audio: "音频", subtitles: "字幕", off: "关闭", settings: "设置" } : {
  audio: "Audio", subtitles: "Subtitles", off: "Off", settings: "Settings"
};
const zh = language === "zh_CN";

const playerEl = ref<HTMLElement>();
const nfPanel = ref<HTMLElement>();
const youtubeCaptionsOpen = ref(false);

const fixtureTracks: Track[] = [
  { key: "ja-human", language: "ja", label: "日本語", type: "manual", origin: "human", format: "text" },
  { key: "en-human", language: "en", label: "English", type: "manual", origin: "human", format: "text" },
  { key: "zh-human", language: "zh-Hans", label: "简体中文", type: "manual", origin: "human", format: "text" },
  { key: "zh-hant", language: "zh-Hant", label: "繁體中文", type: "manual", origin: "human", format: "text" },
  { key: "ko-human", language: "ko", label: "한국어", type: "manual", origin: "human", format: "text" },
  { key: "es-human", language: "es", label: "Español", type: "manual", origin: "human", format: "text" },
  { key: "fr-human", language: "fr", label: "Français", type: "manual", origin: "human", format: "text" },
  { key: "de-human", language: "de", label: "Deutsch", type: "manual", origin: "human", format: "text" },
  { key: "it-human", language: "it", label: "Italiano", type: "manual", origin: "human", format: "text" },
  { key: "pt-human", language: "pt-BR", label: "Português", type: "manual", origin: "human", format: "text" }
];
const tracks = shortYouTubeTracks ? fixtureTracks.slice(0, 1) : fixtureTracks;
const settings = createDefaultSettings(zh ? "zh-CN" : "en-US");
const initial = createPlaybackSession({ mediaId: `${site}:demo`, contextKey: `${site}:demo` }, settings);
const selectionBase = {
  contextKey: `${site}:demo`,
  revision: 1,
  audioLanguage: "ja",
  recommendedTrackKey: "ja-human",
  siteLanguage: site === "youtube" ? "en" : "ja"
};
const selected: NativeSelectionSnapshot = notice
  ? { ...selectionBase, state: "off", trackKey: null }
  : { ...selectionBase, state: "selected", trackKey: "ja-human" };
let session: PlaybackSession = {
  ...initial,
  nativeSelection: selected,
  targetLanguageOverride: null,
  translationOnly: false,
  subtitlesVisible: true,
  firstSubtitleOnTop: true,
  timingOffsetMs: 0
};
let nativeMenuStatus: "mounted" | "unavailable" = "unavailable";
let column: ReturnType<typeof createSecondarySubtitleColumn> | null = null;
let button: ReturnType<typeof createPlayerSettingsButton> | null = null;
let promptController: ReturnType<typeof createPlayerPrompts> | null = null;
let disposeNetflixDom: (() => void) | null = null;

function mediaContext(): MediaContext {
  return {
    siteId: site, siteName: site, active: true, isPlaybackPage: true,
    mediaId: `${site}:demo`, watchId: "demo", contextKey: `${site}:demo`,
    playbackUrl: location.href, url: location.href
  };
}

function getState(): PlayerMenuState {
  const configured = true;
  return playerPresentation(settings, session, tracks, resolveSubtitles(settings, session, tracks, configured), {
    siteId: site,
    availability: "available",
    configured,
    nativeMenuStatus: column?.status ?? nativeMenuStatus,
    loadErrors: {}
  });
}

function applyAction(action: PlayerMenuAction): boolean {
  const selectTrack = (trackKey: string | null) => {
    const track = trackKey ? tracks.find((entry) => entry.key === trackKey && entry.format === "text") : null;
    if (!track) return false;
    session = reducePlaybackSession(session, {
      type: "selection",
      event: {
        cause: "extension",
        snapshot: {
          ...session.nativeSelection,
          contextKey: session.contextKey,
          revision: session.nativeSelection.revision + 1,
          state: "selected",
          trackKey: track.key,
        },
      },
      observedAt: Date.now(),
    }) ?? session;
    return true;
  };
  if (action.type === "firstSubtitle") {
    if (!selectTrack(action.trackKey)) return false;
  } else if (action.type === "restoreFirstSubtitle") {
    if (!selectTrack(session.previousFirstKey)) return false;
  } else if (action.type === "secondSubtitle") {
    session = reducePlaybackSession(session, { type: "secondSubtitle", value: action.value }) ?? session;
  } else if (action.type === "swap") {
    session = reducePlaybackSession(session, { type: "swap" }) ?? session;
  } else if (action.type === "targetLanguage") {
    session = reducePlaybackSession(session, { type: "targetLanguage", value: action.language }) ?? session;
  } else if (action.type === "aiSource") {
    session = reducePlaybackSession(session, { type: "aiSource", value: action.value }) ?? session;
  } else if (action.type === "translationOnly") {
    session = reducePlaybackSession(session, { type: "translationOnly", value: action.value }) ?? session;
  } else if (action.type === "visibility") {
    session = reducePlaybackSession(session, { type: "visibility", value: action.value }) ?? session;
  } else if (action.type === "timingOffset") {
    session = reducePlaybackSession(session, { type: "timingOffset", value: action.value }) ?? session;
  } else {
    // 预览没有后台导航或重载通道：不支持的动作明确失败，不制造空成功。
    return false;
  }
  column?.update();
  publishNativeState();
  button?.update();
  return true;
}

/** 核验真实动作后的会话与解析结果，不以勾选外观代替精确选轨。 */
function publishNativeState(): void {
  const player = playerEl.value;
  if (!player) return;
  const resolved = resolveSubtitles(settings, session, tracks, true);
  player.dataset.sessionSecond = JSON.stringify(session.secondOverride ?? settings.secondSubtitle);
  player.dataset.firstTrack = session.nativeSelection.trackKey ?? "";
  player.dataset.secondTrack = resolved.secondTrack?.key ?? "";
  player.dataset.secondSource = resolved.second.source.kind;
}

/** 合成适配器：只暴露 content 这些模块实际消费的能力；站点私有实现仍由生产模块持有。 */
function adapterShim(controls: SiteAdapter["controls"], geometry: SiteAdapter["geometry"], nativeMenu?: SiteAdapter["nativeMenu"]): SiteAdapter {
  const base = {
    siteId: site,
    mediaContext,
    injectBridge: async () => false,
    observePageData: () => () => {},
    requestTracks: () => {},
    findVideo: () => null,
    observeVideos: () => () => {},
    bindPlayback: () => () => {},
    setNativeSubtitlesHidden: () => {},
    geometry,
    controls,
    dispose: () => {}
  };
  if (nativeMenu) {
    return {
      ...base,
      capabilities: "L2",
      nativeMenu,
      nativeSelection: { read: async () => selected, select: async () => ({ ok: true }), observe: () => () => {} }
    };
  }
  return {
    ...base,
    capabilities: "L1",
    nativeSelection: { read: async () => selected, select: async () => ({ ok: true }), observe: () => () => {} }
  };
}

function rectOf(element: Element | null) {
  const rect = element?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

onMounted(async () => {
  const player = playerEl.value;
  if (!player) return;
  player.dataset.phase = phase;
  await document.fonts.ready;

  if (site === "netflix") {
    const dom = createNetflixDom(window, document, () => Boolean(player.isConnected));
    dom.refresh();
    const menu = createNetflixMenu(window, document, dom, () =>
      tracks.slice(0, 2).map((track) => ({ isNoneTrack: false, displayName: String(track.label) }))
    );
    const adapter = adapterShim(
      { getMount: dom.mount, getAnchor: dom.anchor, observe: dom.observe },
      {
        coordinateSpace: "viewport",
        getMountTarget: () => document.fullscreenElement ?? document.documentElement,
        getFrame: dom.snapshot,
        observe: (listener) => dom.observe(() => listener(dom.snapshot()))
      },
      menu
    );
    let glyphFallback = false;
    column = createSecondarySubtitleColumn({
      adapter,
      getState,
      onAction: (action) => applyAction(action),
      openQuickMenu: () => { button?.openMenu(); },
      onUnsupported: () => { glyphFallback = true; }
    });
    nativeMenuStatus = column.status;
    button = createPlayerSettingsButton({
      adapter,
      iconUrl: playerIconUrl,
      openSettings: async () => ({ ok: true }),
      getState,
      onAction: (action) => applyAction(action),
      getNativeMenuStatus: () => column?.status ?? "unavailable",
      isTakeoverActive: () => true
    });
    if (glyphFallback) button.enableGlyphFallback();
    // 同生产 content 的 geometry.observe → view.controls；自身注入引起的通知也不能重建正在按下的条目。
    const stopGeometry = adapter.geometry.observe(() => {
      column?.update();
      button?.update();
    });
    disposeNetflixDom = () => { stopGeometry(); dom.dispose(); };
    publishNativeState();
  } else if (site === "youtube") {
    const adapter = createYouTubeAdapter({
      pageWindow: window,
      pageDocument: document,
      registry: { siteForUrl: () => mediaContext() }
    });
    button = createPlayerSettingsButton({
      adapter,
      iconUrl: playerIconUrl,
      openSettings: async () => ({ ok: true }),
      getState,
      onAction: (action) => applyAction(action),
      isTakeoverActive: () => true
    });
    adapter.subtitleToggle?.bind({
      onToggleVisibility: () => {
        session = reducePlaybackSession(session, { type: "toggleVisibility" }) ?? session;
        button?.update();
      }
    }).update({ active: true, visible: true, siteLanguage: "en" });
    if (phase === "5" && gear) {
      column = createSecondarySubtitleColumn({
        adapter,
        getState,
        onAction: applyAction,
        openQuickMenu: () => button?.openMenu(),
        onUnsupported: () => button?.enableGlyphFallback()
      });
    }
  } else {
    const controls = createBilibiliControls({ pageWindow: window, pageDocument: document, canMount: () => Boolean(player.isConnected) });
    controls.rebind();
    const geometry: SiteAdapter["geometry"] = {
      coordinateSpace: "player",
      getMountTarget: () => player,
      getFrame: () => {
        const bounds = rectOf(player);
        return {
          frame: bounds ? { left: 0, top: 0, width: bounds.width, height: bounds.height } : null,
          playerBounds: bounds,
          controlsBounds: null,
          controlsVisible: true
        };
      },
      observe: () => () => {}
    };
    const adapter = adapterShim(controls, geometry);
    button = createPlayerSettingsButton({
      adapter,
      iconUrl: playerIconUrl,
      openSettings: async () => ({ ok: true }),
      getState,
      onAction: (action) => applyAction(action),
      isTakeoverActive: () => true
    });
    // 接管读取：生产原生选择层只读 DOM，不改写菜单结构。
    const selection = createBilibiliNativeSelection({
      pageWindow: window,
      pageDocument: document,
      getContextKey: () => `${site}:demo`,
      getTracks: () => tracks,
      getSiteLanguage: () => "zh-CN",
      getRecommendedTrackKey: () => "zh-human"
    });
    void selection.read();
    player.dataset.nativeMenu = "bilibili";
  }

  // 无文字轨提示走生产提示宿主的状态胶囊，不再手画字幕层提示条。
  if (notice) {
    const geometry: SiteAdapter["geometry"] = {
      coordinateSpace: "player",
      getMountTarget: () => player,
      getFrame: () => {
        const bounds = player.getBoundingClientRect();
        return {
          frame: { left: 0, top: 0, width: bounds.width, height: bounds.height },
          playerBounds: bounds,
          controlsBounds: null,
          controlsVisible: true
        };
      },
      observe: () => () => {}
    };
    promptController = createPlayerPrompts({
      adapter: adapterShim({ getMount: () => null, getAnchor: () => null, observe: () => () => {} }, geometry)
    });
    promptController.update({
      key: "noTracks",
      title: previewTranslator.t("playerMenuNoticeNoTracks"),
      variant: "pill",
      tone: "neutral",
      close: () => {}
    });
  }

  // 宿主原生菜单的关闭行为：Escape 由站点自己收起面板，生产只负责先发按键。
  nfPanel.value?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && nfPanel.value) nfPanel.value.style.display = "none";
  });
});

onBeforeUnmount(() => {
  column?.dispose();
  button?.dispose();
  disposeNetflixDom?.();
  promptController?.dispose();
});
</script>

<template>
  <main class="harness" :data-site="site">
    <div
      ref="playerEl"
      class="player"
      :class="[{ narrow, bright: frame === 'bright' }, site === 'netflix' ? 'watch-video' : site === 'youtube' ? 'html5-video-player' : 'bpx-player-container']"
      :id="site === 'youtube' ? 'movie_player' : undefined"
      :style="{ width: `${wide.width}px`, height: `${wide.height}px` }"
    >
      <div class="scene" aria-hidden="true">
        <span>{{ site.toUpperCase() }} · synthetic context</span>
      </div>
      <div v-if="!notice" class="subs" aria-hidden="true">
        <p class="upper">{{ zh ? "列车马上出发。" : "The train will leave soon." }}</p>
        <p class="lower">{{ zh ? "雨が降る前に出発しましょう。" : "雨が降る前に出発しましょう。" }}</p>
      </div>
      <video
        v-if="site === 'youtube'"
        class="yt-video"
        muted
        playsinline
      />

      <!-- Netflix：音讯 / 字幕两列原生面板；第三列由生产 createNetflixMenu 注入 -->
      <div v-if="site === 'netflix'" class="nf-controls" data-uia="controls-standard">
        <div class="nf-row">
          <span class="nf-time">▶ 00:32 / 02:00</span>
          <div class="nf-spacer" />
          <div class="nf-toggle-wrap">
            <button type="button" class="nf-toggle" data-uia="control-audio-subtitle" aria-label="Audio and subtitles">▱</button>
          </div>
          <span class="nf-control-icon" aria-hidden="true">⛶</span>
        </div>
      </div>
      <div
        v-if="site === 'netflix'"
        ref="nfPanel"
        class="nf-panel"
        data-uia="selector-audio-subtitle"
        :style="open ? undefined : 'display:none'"
      >
        <div class="nf-panel-body">
          <section class="nf-column">
            <h3>{{ host.audio }}</h3>
            <ul class="nf-list">
              <li class="nf-item nf-item-selected"><div><svg viewBox="0 0 24 24"><path d="M4 12l6 6L20 6" /></svg><div class="nf-label">日本語 [{{ zh ? "原始" : "Original" }}]</div></div></li>
              <li class="nf-item"><div><div class="nf-label">English</div></div></li>
              <li class="nf-item"><div><div class="nf-label">{{ zh ? "韩语" : "Korean" }}</div></div></li>
              <li class="nf-item"><div><div class="nf-label">{{ zh ? "西班牙语" : "Spanish" }}</div></div></li>
              <li class="nf-item"><div><div class="nf-label">{{ zh ? "法语" : "French" }}</div></div></li>
              <li class="nf-item"><div><div class="nf-label">{{ zh ? "日语 - 口述影像" : "Japanese - Audio Description" }}</div></div></li>
            </ul>
          </section>
          <section class="nf-column">
            <h3>{{ host.subtitles }}</h3>
            <ul class="nf-list">
              <li class="nf-item nf-item-selected" data-uia="subtitle-item-selected-ja">
                <div><svg v-if="injected" data-icon-id="native" viewBox="0 0 24 24"><path d="M4 12l6 6L20 6" /></svg><div class="nf-label">日本語</div></div>
              </li>
              <li class="nf-item" data-uia="subtitle-item-en"><div><div class="nf-label">English</div></div></li>
              <li class="nf-item" data-uia="subtitle-item-ko"><div><div class="nf-label">한국어</div></div></li>
              <li class="nf-item" data-uia="subtitle-item-fr"><div><div class="nf-label">Français</div></div></li>
            </ul>
          </section>
        </div>
      </div>

      <!-- YouTube：CC 位与齿轮菜单；Bilayer glyph 与隐藏 CC 由生产 playerSettingsButton 完成 -->
      <div v-if="site === 'youtube'" class="ytp-chrome-bottom">
        <div class="ytp-right-controls">
          <button v-if="!noCC" type="button" class="ytp-button ytp-subtitles-button" aria-label="Subtitles/CC">CC</button>
          <button type="button" class="ytp-button ytp-settings-button" aria-label="Settings">⚙</button>
        </div>
      </div>
      <div v-if="site === 'youtube' && gear" class="ytp-settings-menu" role="menu" aria-label="Settings" @keydown.esc="youtubeCaptionsOpen = false">
        <div class="ytp-panel">
          <template v-if="youtubeCaptionsOpen">
            <div class="ytp-panel-header">
              <button class="ytp-button ytp-panel-back-button" type="button" :aria-label="zh ? '返回' : 'Back'" @click="youtubeCaptionsOpen = false">‹</button>
              <span class="ytp-panel-title">{{ host.subtitles }}</span>
            </div>
            <div class="ytp-panel-menu">
              <div class="ytp-menuitem" role="menuitemradio" aria-checked="false"><span class="ytp-menuitem-label">{{ host.off }}</span></div>
              <div v-for="track in tracks" :key="track.key" class="ytp-menuitem" role="menuitemradio" :aria-checked="track.key === 'ja-human'">
                <span class="ytp-menuitem-label">{{ track.label }}</span>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="ytp-menuitem" role="menuitem">{{ zh ? "画质" : "Quality" }} ›</div>
            <div class="ytp-menuitem" role="menuitem">{{ zh ? "播放速度" : "Playback speed" }} ›</div>
            <button v-if="phase === '5'" type="button" class="ytp-menuitem" role="menuitem" @click="youtubeCaptionsOpen = true">{{ host.subtitles }} ›</button>
            <div v-else class="ytp-menuitem" role="menuitem">{{ host.subtitles }} ›</div>
            <div class="ytp-menuitem" role="menuitem">{{ zh ? "选项" : "Options" }}</div>
          </template>
        </div>
      </div>

      <!-- Bilibili：原生字幕按钮与菜单 DOM；Bilayer 只挂 glyph，不改菜单结构 -->
      <div v-if="site === 'bilibili'" class="bpx-player-control-wrap">
        <div class="bpx-player-control-bottom-right">
          <div class="bpx-player-ctrl-subtitle">CC</div>
          <div class="bpx-player-ctrl-setting">⚙</div>
        </div>
      </div>
      <div v-if="site === 'bilibili' && open" class="bpx-player-ctrl-subtitle-menu">
        <div class="bili-subtitle-x-subtitle-panel-major-group">
          <div class="bpx-player-ctrl-subtitle-close-switch">{{ host.off }}</div>
          <div class="bpx-player-ctrl-subtitle-language-item bpx-state-active" data-lan="zh-CN">简体中文</div>
          <div class="bpx-player-ctrl-subtitle-language-item" data-lan="en">English</div>
          <div class="bpx-player-row">{{ zh ? "双语字幕" : "Bilingual subtitles" }}</div>
          <div class="bpx-player-row">{{ zh ? "主字幕" : "Primary subtitle" }}</div>
          <div class="bpx-player-row">{{ zh ? "副字幕" : "Secondary subtitle" }}</div>
          <div class="bpx-player-row">{{ zh ? "字幕设置" : "Subtitle settings" }}</div>
        </div>
        <div class="bili-subtitle-x-subtitle-panel-minor-group">
          <div class="bpx-player-ctrl-subtitle-language-item" data-lan="en">English</div>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.harness {
  min-height: 100vh;
  padding: 24px;
  display: grid;
  place-items: center;
  background: #f4ecdd;
}
.player {
  position: relative;
  overflow: hidden;
  color: #f4e5c5;
  background: #142738;
  box-shadow: 0 12px 32px rgb(0 0 0 / 40%);
}
.player.bright {
  background: #b9a47b;
}
.scene {
  position: absolute;
  inset: 0 0 48px;
  background: #142738;
}
.bright .scene {
  background: #b9a47b;
}
.scene::after {
  content: "";
  position: absolute;
  inset: 53% -10% -25%;
  border-radius: 52% 48% 0 0;
  background: #0d0c0b;
  transform: rotate(-2deg);
  opacity: 0.86;
}
.bright .scene::after {
  background: #38444a;
  opacity: 0.72;
}
.scene > span {
  position: absolute;
  z-index: 1;
  top: 22px;
  left: 24px;
  padding: 8px 10px;
  border-radius: 6px;
  color: #5e554b;
  background: #fbf7ef;
  font-size: 13px;
  font-weight: 500;
}
.subs {
  position: absolute;
  z-index: 2;
  right: 5%;
  bottom: 82px;
  left: 5%;
  display: grid;
  justify-items: center;
  gap: 2px;
  pointer-events: none;
}
.subs p {
  max-width: 86%;
  margin: 0;
  padding: 2px 7px;
  overflow-wrap: anywhere;
  text-align: center;
  text-shadow: 0 1px 2px #09090b, 0 0 2px #09090b;
}
.upper {
  color: #fff;
  background: rgb(8 21 33 / 64%);
  font-size: 24px;
  font-weight: 700;
  line-height: 1.28;
}
.lower {
  color: #e9c77a;
  background: rgb(8 21 33 / 64%);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.28;
}

/* Netflix 宿主控件与原生面板 */
.nf-controls {
  position: absolute;
  inset: auto 0 0;
  height: 48px;
  background: #0d0c0b;
}
.nf-row {
  display: flex;
  align-items: center;
  height: 100%;
  padding: 0 16px;
  gap: 12px;
  font: 700 13px Arial, sans-serif;
}
.nf-spacer {
  flex: 1;
}
.nf-time {
  font: 700 13px Arial, sans-serif;
  opacity: 0.85;
}
.nf-toggle-wrap {
  display: flex;
  align-items: center;
}
.nf-toggle,
.nf-control-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  color: inherit;
  background: transparent;
  font-size: 18px;
}
.nf-panel {
  position: absolute;
  z-index: 3;
  right: 16px;
  bottom: 64px;
  display: flex;
  box-sizing: border-box;
  padding: 16px;
  gap: 12px;
  color: #e5e5e5;
  background: #141414;
  font: 14px Arial, sans-serif;
}
.nf-panel-body {
  display: flex;
  flex-direction: row;
  gap: 12px;
}

/* YouTube 宿主控件与齿轮菜单 */
.yt-video {
  position: absolute;
  inset: 0 0 48px;
  width: 100%;
  height: calc(100% - 48px);
  object-fit: cover;
  opacity: 0;
}
.ytp-chrome-bottom {
  position: absolute;
  inset: auto 0 0;
  height: 48px;
  background: #0d0c0b;
}
.ytp-right-controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
  padding: 0 8px;
}
.ytp-button {
  width: 40px;
  height: 40px;
  border: 0;
  color: #f4e5c5;
  background: transparent;
  font: 700 14px Arial, sans-serif;
}
.ytp-settings-menu {
  position: absolute;
  z-index: 3;
  right: 16px;
  bottom: 56px;
  width: max-content;
  padding: 8px 0;
  color: #eee;
  background: rgb(33 33 33 / 98%);
  font: 14px Arial, sans-serif;
}
.ytp-panel {
  width: 300px;
}
.ytp-panel-header {
  display: flex;
  align-items: center;
  white-space: nowrap;
}
.ytp-panel-header .ytp-panel-back-button {
  width: 32px;
  height: 32px;
  padding: 0;
}
.ytp-menuitem {
  padding: 10px 16px;
}

/* Bilibili 宿主控件与原生字幕菜单 */
.bpx-player-control-wrap {
  position: absolute;
  inset: auto 0 0;
  height: 48px;
  background: #0d0c0b;
}
.bpx-player-control-bottom-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
  gap: 8px;
  padding: 0 12px;
  color: #f4e5c5;
  font: 700 14px Arial, sans-serif;
}
.bpx-player-ctrl-setting,
.bpx-player-ctrl-subtitle {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
}
.bpx-player-ctrl-subtitle-menu {
  position: absolute;
  z-index: 3;
  right: 16px;
  bottom: 56px;
  width: 300px;
  padding: 8px 0;
  color: #eee;
  background: rgb(33 33 33 / 98%);
  font: 14px Arial, sans-serif;
}
.bpx-player-ctrl-subtitle-close-switch,
.bpx-player-ctrl-subtitle-language-item,
.bpx-player-row {
  padding: 8px 16px;
}
.bpx-state-active {
  color: #00a1d6;
  font-weight: 700;
}
</style>

<style>
/* 生产注入的节点不携带 Vue 的 scoped 标记，宿主列样式必须全局声明。 */
.harness .nf-column {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 200px;
  min-height: 320px;
  box-sizing: border-box;
}
.harness .nf-column h3 {
  margin: 0;
  font: 700 16px Arial, sans-serif;
}
.harness .nf-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.harness .nf-item {
  display: flex;
  align-items: center;
  min-height: 32px;
  padding: 4px 0;
  color: inherit;
  background: transparent;
  font: 14px Arial, sans-serif;
  text-align: left;
}
.harness .nf-item > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
.harness .nf-item svg {
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
}
.harness .nf-item-selected {
  color: #fff;
  font-weight: 700;
}
.harness .nf-label {
  overflow-wrap: anywhere;
}
.harness .nf-panel-body > button.nf-item {
  flex: 1 0 100%;
  border: 0;
  white-space: normal;
  cursor: pointer;
}
</style>
