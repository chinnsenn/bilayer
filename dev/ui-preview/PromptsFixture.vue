<script setup lang="ts">
import { createApp, h, nextTick, onBeforeUnmount, onMounted, ref, type App } from "vue";
import I18NextVue from "i18next-vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import Panel from "@/player-menu/Panel.vue";
import { buildPanelModel } from "@/player-menu/model";
import { placePanel, type Density } from "@/player-menu/fit";
import type { PlayerMenuAction, PlayerMenuState } from "@/contracts/playerMenu";
import type { PromptView } from "@/player-menu/promptView";
import type { PlaybackSession, TargetLanguage } from "../../extension/src/settingsTypes";
import type { NativeSelectionSnapshot, Track } from "../../extension/src/runtimeTypes";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { createPlaybackSession } from "../../extension/src/content/playbackSession";
import { resolveSubtitles } from "../../extension/src/subtitleSourcePolicy";
import { playerPresentation } from "../../extension/src/content/playerPresentation";
import { createPlayerPrompts } from "../../extension/src/content/playerPrompts";
import { createSubtitleOverlay } from "../../extension/src/content/overlay";
import type { SiteAdapter } from "../../extension/src/content/siteAdapter";
import type { PlayerCoachRequest } from "../../extension/src/content/playerPrompts";
import { translator } from "../../extension/src/i18n";
import { localeBcp47 } from "../../extension/src/localeRegistry";
import playerCss from "@/styles/player-soft.css?inline";
import { COACH_MESSAGES, SIZES, coachAdvance, isCoach, parseConfig, promptView, showsPanel, showsControls, subtitleScene } from "./promptViews";

const params = new URLSearchParams(location.search);
const config = parseConfig(params);
const player = SIZES[config.size];
const controls = showsControls(config);
const coachMode = isCoach(config);
const panelMode = showsPanel(config);

const playerEl = ref<HTMLElement>();
const barEl = ref<HTMLElement>();
const triggerEl = ref<HTMLButtonElement>();
let prompts: ReturnType<typeof createPlayerPrompts> | null = null;
let overlay: ReturnType<typeof createSubtitleOverlay> | null = null;
let portal: HTMLElement | null = null;
let stageRoot: HTMLElement | null = null;
let panelApp: App | null = null;
let resizeObserver: ResizeObserver | null = null;

const settings = createDefaultSettings(localeBcp47(config.language));
const selected: NativeSelectionSnapshot = {
  contextKey: `${config.host}:demo`,
  revision: 1,
  state: "selected",
  trackKey: "ja-human",
  audioLanguage: "ja",
  recommendedTrackKey: "ja-human",
  siteLanguage: "ja",
};
const textTracks: Track[] = [
  { key: "ja-human", language: "ja", label: "日本語", type: "manual", origin: "human", format: "text" },
  { key: "en-human", language: "en", label: "English", type: "manual", origin: "human", format: "text" },
  { key: "zh-human", language: "zh-Hans", label: "简体中文", type: "manual", origin: "human", format: "text" },
  { key: "ko-asr", language: "ko", label: "한국어", type: "asr", origin: "asr", format: "text" },
];
const session: PlaybackSession = {
  ...createPlaybackSession({ mediaId: `${config.host}:demo`, contextKey: `${config.host}:demo` }, settings),
  nativeSelection: selected,
  secondOverride: { kind: "ai" },
  targetLanguageOverride: null,
  translationOnly: config.translationOnly,
  subtitlesVisible: config.visible,
  firstSubtitleOnTop: config.firstOnTop,
  timingOffsetMs: 0,
};
const menuState: PlayerMenuState = playerPresentation(
  settings,
  session,
  textTracks,
  resolveSubtitles(settings, session, textTracks, true),
  { siteId: config.host, availability: "available", configured: true, nativeMenuStatus: "unavailable", loadErrors: {} },
);
const model = buildPanelModel(menuState, translator.t);

/** 生产 SiteAdapter 的最小实现：几何驱动提示宿主，其余入口在证据页里不参与。 */
function previewAdapter(playerRoot: HTMLElement): SiteAdapter {
  const center = () => ({ siteId: config.host, siteName: config.host, active: true, isPlaybackPage: true, mediaId: `${config.host}:demo`, watchId: "demo", contextKey: `${config.host}:demo`, playbackUrl: location.href, url: location.href });
  return {
    siteId: config.host,
    capabilities: "L0",
    mediaContext: center,
    injectBridge: async () => false,
    observePageData: () => () => {},
    requestTracks: () => {},
    findVideo: () => null,
    observeVideos: () => () => {},
    bindPlayback: () => () => {},
    setNativeSubtitlesHidden: () => {},
    geometry: {
      coordinateSpace: "player",
      getMountTarget: () => playerRoot,
      getFrame: () => {
        const bounds = playerRoot.getBoundingClientRect();
        if (!(bounds.width > 0) || !(bounds.height > 0))
          return { frame: null, playerBounds: null, controlsBounds: null, controlsVisible: controls };
        return {
          frame: { left: 0, top: 0, width: bounds.width, height: bounds.height },
          playerBounds: bounds,
          controlsBounds: controls ? barEl.value?.getBoundingClientRect() ?? null : null,
          controlsVisible: controls,
        };
      },
      observe: () => () => {},
    },
    controls: { getMount: () => null, getAnchor: () => (triggerEl.value as Element | null), observe: () => () => {} },
    dispose: () => {},
  };
}

/** 与 controller 同一套落点：测量真实面板高度，不手写密度。 */
async function layoutPanel(): Promise<void> {
  if (!playerEl.value || !triggerEl.value || !portal || !stageRoot) return;
  const playerRect = playerEl.value.getBoundingClientRect();
  const triggerRect = triggerEl.value.getBoundingClientRect();
  const panelRect = stageRoot.querySelector<HTMLElement>(".bl2-video-panel")?.getBoundingClientRect();
  if (!panelRect) return;
  const spot = placePanel(
    { left: triggerRect.left, top: triggerRect.top, right: triggerRect.right, bottom: triggerRect.bottom },
    { left: playerRect.left, top: playerRect.top, right: playerRect.right, bottom: playerRect.bottom },
    { width: panelRect.width, height: panelRect.height },
  );
  portal.style.left = `${spot.left - playerRect.left}px`;
  portal.style.top = `${spot.top - playerRect.top}px`;
  portal.style.visibility = "visible";
}

/** 面板 coach 的目标与提示点：只取 controller 相同的真实行矩形。 */
const COACH_SELECTORS = [
  ["second", '[data-guide="second"]'],
  ["ai", '[data-guide="ai"]'],
  ["options", '[data-guide="visibility"], [data-guide="timing"]'],
] as const;

function coachSteps(): PlayerCoachRequest[] {
  if (!stageRoot) return [];
  return COACH_SELECTORS.flatMap(([id, selector], index) => {
    const box = stageRoot?.querySelector(selector)?.getBoundingClientRect();
    if (!box || !(box.width > 0) || !(box.height > 0)) return [];
    const target = { x: box.left, y: box.top, width: box.width, height: box.height };
    const width = 310;
    const height = 132;
    const right = target.x + target.width + 12;
    const tip = right + width <= window.innerWidth - 16 ? right : Math.max(16, target.x - width - 12);
    return [{
      message: translator.instance.t(COACH_MESSAGES[index]) as string,
      target,
      tip: { x: tip, y: Math.max(16, Math.min(target.y + target.height / 2 - height / 2, window.innerHeight - height - 16)) },
    }];
  });
}

function mountPanel(playerRoot: HTMLElement): void {
  portal = document.createElement("div");
  portal.style.cssText = "position:absolute;z-index:8;left:0;top:0;width:0;height:0;overflow:visible;visibility:hidden;pointer-events:none";
  const shadow = portal.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `${playerCss}
    .stage { pointer-events: auto; width: max-content; }
    .stage > [data-bl2-root] { width: max-content; }`;
  const stage = document.createElement("div");
  stage.className = "stage";
  shadow.append(style, stage);
  playerRoot.append(portal);
  stageRoot = stage;
  panelApp = createApp({
    render: () => h(BlThemeRoot, { surface: "video", lang: localeBcp47(config.language) }, () =>
      h(Panel, {
        model,
        density: "std" as Density,
        pending: false,
        failed: false,
        run: async (action: PlayerMenuAction) => Boolean(action),
        openSettings: () => {},
      }),
    ),
  });
  panelApp.use(I18NextVue, { i18next: translator.instance });
  panelApp.mount(stage);
}

/** 费用确认保存失败的取证：动作抛出后由 Prompts.vue 留在原卡片上。 */
function withActionFailure(view: PromptView | null): PromptView | null {
  if (!view || !config.failAction) return view;
  const fail = () => Promise.reject(new Error("synthetic_action_failure"));
  return {
    ...view,
    primary: view.primary ? { ...view.primary, run: fail } : undefined,
    secondary: view.secondary ? { ...view.secondary, run: fail } : undefined,
    dismiss: view.dismiss ? { ...view.dismiss, run: fail } : undefined,
  };
}

onMounted(async () => {
  const playerRoot = playerEl.value;
  if (!playerRoot) return;
  overlay = createSubtitleOverlay({
    coordinateSpace: "player",
    getMountTarget: () => playerRoot,
    getMountFrame: () => {
      const bounds = playerRoot.getBoundingClientRect();
      return { left: 0, top: 0, width: bounds.width, height: bounds.height };
    },
  });
  overlay.applySettings(settings);
  overlay.mount();
  const scene = subtitleScene(config);
  overlay.render({ primaryCues: scene.primary, secondaryCues: scene.secondary, pending: scene.pending });

  prompts = createPlayerPrompts({
    adapter: previewAdapter(playerRoot),
    getSubtitleRects: () => overlay?.getSubtitleRects() ?? [],
  });
  const view = withActionFailure(promptView(config));
  if (view) prompts.update(view);
  window.addEventListener("resize", relayout);

  if (!panelMode || !controls) return;
  mountPanel(playerRoot);
  await nextTick();
  await layoutPanel();
  resizeObserver = new ResizeObserver(() => void layoutPanel());
  resizeObserver.observe(playerRoot);
  if (!coachMode) return;
  const steps = coachSteps();
  if (!steps.length) return;
  prompts.coach(steps);
  // 截图脚本按真实 tooltip 几何点击“下一步”：coach 状态归 Prompts.vue，夹具不伪造步骤。
  playerEl.value?.setAttribute("data-coach-tips", JSON.stringify(steps.map((step) => step.tip)));
  playerEl.value?.setAttribute("data-coach-advance", String(coachAdvance(config)));
});

function relayout(): void {
  const view = withActionFailure(promptView(config));
  if (view) prompts?.update(view);
}

onBeforeUnmount(() => {
  window.removeEventListener("resize", relayout);
  resizeObserver?.disconnect();
  panelApp?.unmount();
  prompts?.dispose();
  prompts = null;
  portal?.remove();
  overlay?.unmount();
});
</script>
<template>
  <div class="harness" :data-scenario="config.scenario">
    <div
      ref="playerEl"
      class="player"
      :class="`frame-${config.frame}`"
      :style="{ width: `${player.width}px`, height: `${player.height}px` }"
    >
      <div class="scene" aria-hidden="true">
        <span>{{ config.host.toUpperCase() }} · synthetic context</span>
      </div>
      <div
        ref="barEl"
        class="bar"
        :class="{ 'is-hidden': !controls }"
      >
        <span>▶</span>
        <span>00:32 / 02:00</span>
        <span class="spacer" />
        <button
          ref="triggerEl"
          class="trigger"
          type="button"
          aria-label="Open Bilayer menu"
        >
          ▱
        </button>
        <span>⚙</span>
        <span>□</span>
      </div>
    </div>
  </div>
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
.player.frame-bright {
  background: #b9a47b;
}
.scene {
  position: absolute;
  inset: 0 0 48px;
  overflow: hidden;
  background: #142738;
}
.frame-bright .scene {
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
.frame-bright .scene::after {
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
.bar {
  position: absolute;
  inset: auto 0 0;
  display: flex;
  align-items: center;
  gap: 18px;
  height: 48px;
  padding: 0 24px;
  color: #f4e5c5;
  background: #0d0c0b;
  font-size: 13px;
  font-weight: 700;
}
.bar.is-hidden {
  display: none;
}
.spacer {
  flex: 1;
}
.trigger {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  color: inherit;
  background: transparent;
}
.trigger:focus-visible {
  outline: 2px solid #f0603f;
  outline-offset: 2px;
}
</style>
