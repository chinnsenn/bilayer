<script setup lang="ts">
import { computed, createApp, h, nextTick, onBeforeUnmount, onMounted, reactive, ref, type App } from "vue";
import I18NextVue from "i18next-vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import Panel from "@/player-menu/Panel.vue";
import { buildPanelModel } from "@/player-menu/model";
import { availableHeights, bottomLineOf, pickDensity, placePanel, type Density, type Rect } from "@/player-menu/fit";
import type { PlayerMenuAction, PlayerMenuState } from "@/contracts/playerMenu";
import type { PlaybackSession, SecondSubtitleChoice, TargetLanguage } from "../../extension/src/settingsTypes";
import type { NativeSelectionSnapshot, Track } from "../../extension/src/runtimeTypes";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { createPlaybackSession } from "../../extension/src/content/playbackSession";
import { resolveSubtitles } from "../../extension/src/subtitleSourcePolicy";
import { playerPresentation } from "../../extension/src/content/playerPresentation";
import playerCss from "@/styles/player-soft.css?inline";
import { language } from "./fixtures";
import { translator } from "../../extension/src/i18n";
import { localeBcp47 } from "../../extension/src/localeRegistry";

/** 与原型截图顶部状态 JSON 同维；review 的 sourceState 只作为 AI 输入轨是否为图像的模拟。 */
interface MenuConfig {
  host: "netflix" | "youtube" | "bilibili";
  size: "standard" | "narrow" | "short";
  aiService: "available" | "missing";
  sourceState: "text" | "nontext";
  menuState: "ready" | "reading" | "no-video" | "no-tracks" | "failed";
  second: "auto" | "native" | "ai" | "off" | "track";
  secondTrack?: string;
  target: "my" | TargetLanguage;
  source: "first" | "preferred";
  visible: boolean;
  swapped: boolean;
  firstTrack: string;
  timing: number;
  translationOnly: boolean;
  takeover: "enabled" | "global-off" | "site-off" | "lost-access";
  /** 原型 M009 通过真实互换得到内容顺序与结果提示。 */
  swapAction?: boolean;
}

const params = new URLSearchParams(location.search);
const stateName = params.get("state") ?? "default";
const frame = params.get("frame") === "bright" ? "bright" : "dark";
const view = params.get("view") === "focus" ? "focus" : "panel";
const action = params.get("action");

function namedConfig(name: string): MenuConfig {
  const base: MenuConfig = {
    host: params.get("site") === "youtube" ? "youtube" : params.get("site") === "bilibili" ? "bilibili" : "netflix",
    size: params.get("size") === "narrow" ? "narrow" : params.get("size") === "short" ? "short" : "standard",
    aiService: "available",
    sourceState: "text",
    menuState: "ready",
    second: "auto",
    target: "my",
    source: "first",
    visible: true,
    swapped: false,
    firstTrack: "ja-human",
    timing: 0,
    translationOnly: false,
    takeover: "enabled",
  };
  const ai = { second: "ai" as const, target: "ko" as const, source: "preferred" as const, firstTrack: "ko-asr" };
  switch (name) {
    case "ai":
    case "overlap":
      return { ...base, ...ai };
    case "native":
      return { ...base, second: "native", target: "zh-Hans" };
    case "auto-ai":
      return { ...base, second: "auto", target: "es", firstTrack: "en-human" };
    case "track-missing":
      return { ...base, second: "track", secondTrack: "vanished" };
    case "hidden":
      return { ...base, visible: false };
    case "swapped":
      return { ...base, swapped: true };
    case "offset":
      return { ...base, timing: 0.3 };
    case "reading":
    case "no-video":
    case "no-tracks":
      return { ...base, menuState: name };
    case "unread":
      return { ...base, menuState: "failed" };
    case "no-service":
      return { ...base, ...ai, aiService: "missing" };
    case "non-text":
      return { ...base, ...ai, aiService: "missing", sourceState: "nontext" };
    case "takeover-off":
      return { ...base, takeover: "lost-access" };
    default:
      return base;
  }
}

const rawProfile = params.get("p");
const config: MenuConfig = rawProfile ? (JSON.parse(rawProfile) as MenuConfig) : namedConfig(stateName);
const PLAYER = {
  standard: { width: 1100, height: 650 },
  narrow: { width: 360, height: 520 },
  short: { width: 360, height: 270 },
} as const;
const player = PLAYER[config.size];
const takeover = config.takeover === "enabled";
const opened = takeover && view === "panel";
const configured = config.aiService !== "missing";

const selected = (trackKey: string): NativeSelectionSnapshot => ({
  contextKey: "p1",
  revision: 2,
  state: "selected",
  trackKey,
  audioLanguage: "ja",
  recommendedTrackKey: trackKey,
  siteLanguage: "ja",
});
const textTracks: Track[] = [
  { key: "ko-asr", language: "ko", label: "한국어", type: "asr", origin: "asr", format: "text" },
  { key: "ja-human", language: "ja", label: "日本語", type: "manual", origin: "human", format: "text" },
  { key: "en-human", language: "en", label: "English", type: "manual", origin: "human", format: "text" },
  { key: "zh-human", language: "zh-Hans", label: "简体中文", type: "manual", origin: "human", format: "text" },
];
/** 图像源只在 sourceState=nontext 时作为 AI 输入轨参与模型，不进入文本轨选择列表。 */
const imageTrack: Track = { key: "cover", language: "ja", label: "画像", type: "image", origin: "human", format: "image" };
const tracks = [...textTracks, imageTrack];

const settings = createDefaultSettings(localeBcp47(language));
settings.aiSource = config.source === "preferred" ? { kind: "language", language: "ja" } : { kind: "first" };
settings.secondSubtitle = { kind: config.second === "track" ? "auto" : config.second };
const initial = createPlaybackSession({ mediaId: `${config.host}:demo`, contextKey: "p1" }, settings);
const trackOverride: SecondSubtitleChoice | null = config.second === "track"
  ? { kind: "track", trackKey: config.secondTrack ?? "missing" }
  : null;
const session = reactive<PlaybackSession>({
  ...initial,
  nativeSelection: selected(config.firstTrack),
  secondOverride: trackOverride,
  targetLanguageOverride: config.target === "my" ? null : config.target,
  translationOnly: config.translationOnly,
  subtitlesVisible: config.visible,
  firstSubtitleOnTop: config.swapAction ? true : !config.swapped,
  timingOffsetMs: Math.round(config.timing * 1000),
});
const availability =
  config.menuState === "reading" ? "unknown" : config.menuState === "failed" ? "unread" : config.menuState === "no-tracks" ? "none" : "available";
const MENU_READINESS = {
  reading: "reading",
  "no-video": "noVideo",
  "no-tracks": "noTracks",
  failed: "unread",
} as const;
const state = computed<PlayerMenuState>(() => {
  const resolved = resolveSubtitles(settings, session, tracks, configured);
  const basePresented = playerPresentation(settings, session, tracks, resolved, {
    siteId: config.host,
    availability,
    configured,
    nativeMenuStatus: "unavailable",
    loadErrors: {},
  });
  const glossaryStatus = params.get('glossary-status') ?? 'bound';
  const glossaryBound = ['bound', 'missing', 'partial'].includes(glossaryStatus);
  const presented = { ...basePresented, ...(params.get('glossary') === '1' ? { glossary: {
    mediaId: 'netflix:81629304', contextKey: 'p1', sourceLanguage: 'en', targetLanguage: 'zh-Hans',
    status: glossaryStatus === 'loading' ? 'loading' as const : glossaryStatus === 'candidates' ? 'candidates' as const
      : glossaryStatus === 'error' || glossaryStatus === 'rate-limit' ? 'error' as const : glossaryStatus === 'unbound' ? 'unbound' as const : 'bound' as const,
    queried: ['wikidata', 'tvmaze', 'anilist'] as ('wikidata' | 'tvmaze' | 'anilist')[],
    title: 'The Glass Harbor',
    ...(glossaryBound ? { activeTitle: 'The Glass Harbor', workId: 'wikidata:Q45', links: { wikidata: 'Q45', tvmaze: '94798' }, entryCount: 3, recognition: 'automatic' as const } : {}),
    ...(glossaryStatus === 'missing' ? { missingSourceNames: true } : {}),
    ...(glossaryStatus === 'partial' ? { failures: { tvmaze: 'permission' as const } } : {}),
    ...(glossaryStatus === 'rate-limit' ? { failures: { wikidata: 'rate_limit' as const, tvmaze: 'rate_limit' as const, anilist: 'rate_limit' as const } } : {}),
    ...(glossaryStatus === 'candidates' ? { candidateCount: 2, candidates: [
      { qid: 'Q45', source: 'wikidata' as const, id: 'Q45', title: 'The Glass Harbor', year: '2023', kind: 'series' as const, description: 'Television series' },
      { source: 'tvmaze' as const, id: '94798', title: 'The Glass Harbor', year: '2023', kind: 'series' as const, description: 'Television series' },
    ] } : {}), ...(glossaryStatus === 'error' ? { errorCode: 'network' as const } : {}), ai: resolved.second.source.kind === 'ai',
  } } : {}) };
  if (config.menuState !== "ready")
    return { ...presented, readiness: MENU_READINESS[config.menuState] };
  if (config.sourceState === "nontext")
    return {
      ...presented,
      resolved: { ...presented.resolved, aiSourceTrackKey: "cover" },
      readiness: configured ? "sourceNotText" : "providerMissing",
    };
  return presented;
});
const model = computed(() => buildPanelModel(state.value, translator.t));
const pending = ref(false);
const failed = ref(false);

const firstLine = "We should leave before the rain arrives.";
const secondLine = "雨が降る前に出発しましょう。";
const upperLine = computed(() => (session.firstSubtitleOnTop ? firstLine : secondLine));
const lowerLine = computed(() => (session.firstSubtitleOnTop ? secondLine : firstLine));
const blockingState = ["reading", "no-video", "no-tracks", "failed"].includes(config.menuState);
const showUpper = computed(
  () => takeover && !blockingState && session.subtitlesVisible && !(session.translationOnly && session.firstSubtitleOnTop),
);
const showLower = computed(
  () => takeover && !blockingState && session.subtitlesVisible && !(session.translationOnly && !session.firstSubtitleOnTop),
);

const playerEl = ref<HTMLElement>();
const triggerEl = ref<HTMLButtonElement>();
const density = ref<Density>("std");
const probeDensity = ref<Density>("std");
let portal: HTMLElement | null = null;
let stageRoot: HTMLElement | null = null;
let probeRoot: HTMLElement | null = null;
let panelApp: App | null = null;
let probeApp: App | null = null;
let resizeObserver: ResizeObserver | null = null;

function apply(action: PlayerMenuAction): void {
  switch (action.type) {
    case "swap":
      session.firstSubtitleOnTop = !session.firstSubtitleOnTop;
      break;
    case "visibility":
      session.subtitlesVisible = action.value;
      break;
    case "timingOffset":
      session.timingOffsetMs = action.value;
      break;
    case "secondSubtitle":
      session.secondOverride = action.value;
      break;
    case "targetLanguage":
      session.targetLanguageOverride = action.language;
      break;
    case "aiSource":
      session.aiSourceOverride = action.value;
      break;
    case "translationOnly":
      session.translationOnly = action.value;
      break;
    default:
      break;
  }
}

function position(): void {
  if (!playerEl.value || !triggerEl.value || !portal || !stageRoot) return;
  const playerRect = playerEl.value.getBoundingClientRect();
  const triggerRect = triggerEl.value.getBoundingClientRect();
  const panelEl = stageRoot.querySelector<HTMLElement>(".bl2-video-panel");
  if (!panelEl) return;
  const panelRect = panelEl.getBoundingClientRect();
  const spot = placePanel(
    { left: triggerRect.left, top: triggerRect.top, right: triggerRect.right, bottom: triggerRect.bottom },
    { left: playerRect.left, top: playerRect.top, right: playerRect.right, bottom: playerRect.bottom },
    { width: panelRect.width, height: panelRect.height },
  );
  portal.style.left = `${spot.left - playerRect.left}px`;
  portal.style.top = `${spot.top - playerRect.top}px`;
  portal.style.visibility = "visible";
  portal.dataset.geometry = JSON.stringify({
    density: density.value,
    width: panelRect.width,
    height: panelRect.height,
    left: spot.left - playerRect.left,
    top: spot.top - playerRect.top,
    rightInset: playerRect.right - spot.left - panelRect.width,
    bottomGap: triggerRect.top - spot.top - panelRect.height,
    scrollHeight: panelEl.scrollHeight,
    clientHeight: panelEl.clientHeight,
    playerWidth: playerRect.width,
    playerHeight: playerRect.height,
  });
}

/** 与 controller 同一套选档与落点：测量真实面板高度，不手写密度。 */
async function layout(): Promise<void> {
  if (!playerEl.value || !triggerEl.value || !portal || !stageRoot || !probeRoot) return;
  const playerRect = playerEl.value.getBoundingClientRect();
  const triggerRect = triggerEl.value.getBoundingClientRect();
  const bounds: Rect = { left: playerRect.left, top: playerRect.top, right: playerRect.right, bottom: playerRect.bottom };
  const anchor: Rect = { left: triggerRect.left, top: triggerRect.top, right: triggerRect.right, bottom: triggerRect.bottom };
  const limits = availableHeights(bounds, bottomLineOf(anchor));
  const chosen = await pickDensity(
    async (candidate) => {
      probeDensity.value = candidate;
      await nextTick();
      return probeRoot?.firstElementChild?.getBoundingClientRect().height ?? Infinity;
    },
    { ...limits, playerHeight: playerRect.height },
  );
  const target = chosen === "std" && playerRect.width < 640 ? "compact" : chosen;
  const collapsed = (value: Density) => value === "bar" || value === "tiny";
  const requestedDensity = params.get('density');
  density.value = requestedDensity && ['std', 'compact', 'min', 'bar', 'tiny'].includes(requestedDensity)
    ? requestedDensity as Density : failed.value && collapsed(target) && !collapsed(density.value) ? density.value : target;
  await nextTick();
  position();
}

async function run(action: PlayerMenuAction): Promise<boolean> {
  if (action && params.get("action") === "pending") {
    pending.value = true;
    return new Promise<boolean>(() => {});
  }
  if (params.get("action") === "failed") {
    failed.value = true;
    return false;
  }
  apply(action);
  await nextTick();
  await layout();
  return true;
}

function renderPanel(d: Density) {
  return h(BlThemeRoot, { surface: "video", lang: localeBcp47(language) }, () =>
    h(Panel, {
      model: model.value,
      density: d,
      pending: pending.value,
      failed: failed.value,
      run,
      openSettings: () => {},
    }),
  );
}

onMounted(async () => {
  if (!opened || !playerEl.value) return;
  const host = playerEl.value;
  portal = document.createElement("div");
  portal.style.cssText = "position:absolute;z-index:8;left:0;top:0;width:0;height:0;overflow:visible;visibility:hidden;pointer-events:none";
  const shadow = portal.attachShadow({ mode: params.get('shadow') === 'open' ? 'open' : 'closed' });
  const style = document.createElement("style");
  style.textContent = `${playerCss}
    .stage { pointer-events: auto; width: max-content; }
    .stage > [data-bl2-root], .probe > [data-bl2-root] { width: max-content; }
    .probe { position: absolute; visibility: hidden; pointer-events: none; left: 0; top: 0; }`;
  const probe = document.createElement("div");
  probe.className = "probe";
  probe.inert = true;
  probe.setAttribute("aria-hidden", "true");
  const stage = document.createElement("div");
  stage.className = "stage";
  stage.dataset.instance = 'real';
  shadow.append(style, probe, stage);
  host.append(portal);
  probeRoot = probe;
  stageRoot = stage;
  panelApp = createApp({ render: () => renderPanel(density.value) });
  probeApp = createApp({ render: () => renderPanel(probeDensity.value) });
  panelApp.use(I18NextVue, { i18next: translator.instance });
  probeApp.use(I18NextVue, { i18next: translator.instance });
  panelApp.mount(stage);
  probeApp.mount(probe);
  resizeObserver = new ResizeObserver(() => position());
  resizeObserver.observe(stage);
  await nextTick();
  await layout();
  if (config.swapAction || action === "pending" || action === "failed") {
    stage.querySelector<HTMLElement>('[data-fid="swap"]')?.click();
    await nextTick();
    await nextTick();
    await layout();
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  panelApp?.unmount();
  probeApp?.unmount();
  portal?.remove();
});
</script>
<template>
  <div
    class="harness"
    :data-state="stateName"
  >
    <div
      ref="playerEl"
      class="player"
      :class="`frame-${frame}`"
      :style="{ width: `${player.width}px`, height: `${player.height}px` }"
    >
      <div
        class="scene"
        aria-hidden="true"
      >
        <span>{{ config.host.toUpperCase() }} · synthetic context</span>
      </div>
      <div
        v-if="takeover && (showUpper || showLower)"
        class="subs"
        aria-hidden="true"
      >
        <p
          v-if="showUpper"
          class="upper"
        >
          {{ upperLine }}
        </p>
        <p
          v-if="showLower"
          class="lower"
        >
          {{ lowerLine }}
        </p>
      </div>
      <div class="bar">
        <span>▶</span>
        <span>00:32 / 02:00</span>
        <span class="spacer" />
        <button
          v-if="takeover"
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
