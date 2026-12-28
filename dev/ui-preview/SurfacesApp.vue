<script setup lang="ts">
// [INPUT]: 语言注册表、共享主题与预览路由。
// [OUTPUT]: 切换界面、语言、主题和站点授权场景。
// [POS]: 独立预览的外层工作区。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import BlBrandMark from "@/components/soft/BlBrandMark.vue";
import { loadSoftFonts } from "@/components/soft/fonts";
import geist400 from "@/assets/fonts/geist-mono-400.woff2?url";
import geist500 from "@/assets/fonts/geist-mono-500.woff2?url";
import jakarta500 from "@/assets/fonts/plus-jakarta-sans-500.woff2?url";
import jakarta700 from "@/assets/fonts/plus-jakarta-sans-700.woff2?url";
import { SETTINGS_DRAWER_MOTION_DURATION_MS, SETTINGS_DRAWER_MOTION_EASING } from "../../extension/src/settingsDrawerMotion";
import { LOCALE_ENTRIES } from "../../extension/src/localeRegistry";
import {
  createDrawerMotionController,
  settingsDrawerInputModeFromClick,
  type DrawerMotionState,
} from "./drawerMotion";

type SurfaceId = "settings" | "drawer" | "player" | "onboarding" | "popup";
type PlayerSub = "menu" | "prompts" | "native";

const q = new URLSearchParams(location.search);
const surface = ref<SurfaceId>(
  (["settings", "drawer", "player", "onboarding", "popup"].includes(q.get("surface") ?? "")
    ? q.get("surface")
    : "settings") as SurfaceId,
);
const theme = ref<"light" | "dark">(q.get("theme") === "dark" ? "dark" : "light");
const language = ref<string>(q.get("language") || "zh_CN");
const previewLanguages = [...LOCALE_ENTRIES.map((entry) => ({ value: entry.id, label: entry.autonym })), { value: "pseudo", label: "Pseudo" }];
const playerSub = ref<PlayerSub>("menu");
const drawerMotionState = reactive<DrawerMotionState>({
  open: true,
  mounted: true,
  animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  phase: "open",
  generation: 0,
});
const drawerFrame = ref<HTMLIFrameElement | null>(null);
const drawerToggle = ref<HTMLButtonElement | null>(null);
const drawerMotion = createDrawerMotionController({
  isReducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  isTrustedCloseMessage: (event) => event.source === drawerFrame.value?.contentWindow
    && event.origin === location.origin,
  onStateChange: (state) => {
    Object.assign(drawerMotionState, state);
    if (!state.open && document.activeElement === drawerFrame.value) {
      drawerToggle.value?.focus({ preventScroll: true });
    }
  },
});
const drawerOpen = computed(() => drawerMotionState.open);
const drawerMotionStyle = computed(() => ({
  "--drawer-motion-duration": `${drawerMotionState.animate ? SETTINGS_DRAWER_MOTION_DURATION_MS : 0}ms`,
  "--drawer-motion-easing": SETTINGS_DRAWER_MOTION_EASING,
}));
const drawerLeaveGenerations = new WeakMap<Element, number>();
const partialSiteAccess = ref(true);

function toggleDrawer(event: MouseEvent): void {
  const inputMode = settingsDrawerInputModeFromClick(event);
  if (drawerOpen.value) drawerMotion.close(inputMode);
  else drawerMotion.open(inputMode);
}

function beforeDrawerEnter(element: Element): void {
  drawerLeaveGenerations.delete(element);
}

function beforeDrawerLeave(element: Element): void {
  drawerLeaveGenerations.set(element, drawerMotion.state.generation);
}

function afterDrawerLeave(element: Element): void {
  const generation = drawerLeaveGenerations.get(element);
  drawerLeaveGenerations.delete(element);
  if (generation !== undefined) drawerMotion.finishExit(generation);
}

const TABS: Array<{ id: SurfaceId; zh: string; en: string }> = [
  { id: "settings", zh: "设置页", en: "Settings" },
  { id: "drawer", zh: "播放器内抽屉", en: "Player Drawer" },
  { id: "player", zh: "播放器叠加层", en: "Player Overlay" },
  { id: "onboarding", zh: "欢迎页", en: "Onboarding" },
  { id: "popup", zh: "工具栏弹窗", en: "Popup" },
];

const settingsUrl = computed(
  () => `/surface-frame.html?surface=settings&language=${language.value}&theme=${theme.value}`,
);
const drawerUrl = computed(
  () => `/surface-frame.html?surface=drawer&drawer=1&language=${language.value}&theme=${theme.value}`,
);
const onboardingUrl = computed(
  () =>
    `/surface-frame.html?surface=onboarding&language=${language.value}&theme=${theme.value}&access=${partialSiteAccess.value ? "partial" : "granted"}`,
);
const popupUrl = computed(
  () => `/surface-frame.html?surface=popup&language=${language.value}&theme=${theme.value}`,
);
const playerUrl = computed(() => {
  if (playerSub.value === "prompts") {
    return `/prompts.html?state=aiDemand&site=netflix&language=${language.value}`;
  }
  if (playerSub.value === "native") {
    return `/native.html?site=netflix&language=${language.value}`;
  }
  return `/player-menu.html?site=netflix&language=${language.value}&state=ai&size=standard`;
});

watch([surface, theme, language], () => {
  const url = new URL(location.href);
  url.searchParams.set("surface", surface.value);
  url.searchParams.set("theme", theme.value);
  url.searchParams.set("language", language.value);
  history.replaceState(null, "", url);
});

onMounted(() => {
  void loadSoftFonts(document, language.value, {
    geistMono400: new URL(geist400, location.href).href,
    geistMono500: new URL(geist500, location.href).href,
    plusJakartaSans500: new URL(jakarta500, location.href).href,
    plusJakartaSans700: new URL(jakarta700, location.href).href,
  });
  drawerMotion.connect(window);
});

onBeforeUnmount(() => drawerMotion.dispose());
</script>

<template>
  <BlThemeRoot :theme="theme" :lang="language" class="studio-root">
    <div class="studio" data-bilayer-ui-preview-only>
      <header class="studio-bar">
        <div class="studio-brand">
          <BlBrandMark />
          <div class="studio-title">
            <strong>Bilayer · Frosted Slate</strong>
            <small>{{ language === "zh_CN" ? "真实生产界面 · 5 套实景预览" : "Live Production Surfaces · 5 Views" }}</small>
          </div>
        </div>

        <nav class="surf-tabs" role="tablist" :aria-label="language === 'zh_CN' ? '五界面切换' : 'Surface switcher'">
          <button
            v-for="tab in TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="surf-tab"
            :aria-selected="surface === tab.id"
            @click="surface = tab.id"
          >
            {{ language === "zh_CN" ? tab.zh : tab.en }}
          </button>
        </nav>

        <div class="studio-tools">
          <select v-model="language" class="tool-btn" aria-label="Language">
            <option v-for="item in previewLanguages" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
          <button
            type="button"
            class="tool-btn"
            @click="theme = theme === 'light' ? 'dark' : 'light'"
          >
            {{ theme === "light" ? (language === "zh_CN" ? "深色" : "Dark") : (language === "zh_CN" ? "浅色" : "Light") }}
          </button>
          <a href="/" class="tool-link">{{ language === "zh_CN" ? "组件画廊" : "Gallery" }}</a>
        </div>
      </header>

      <!-- 1. 完整设置页 -->
      <section v-if="surface === 'settings'" class="stage-box stage-settings">
        <iframe
          :key="settingsUrl"
          :src="settingsUrl"
          class="frame-full"
          :title="language === 'zh_CN' ? '设置页' : 'Settings'"
        />
      </section>

      <!-- 2. 播放器内右侧抽屉（真实 ?drawer=1） -->
      <section v-else-if="surface === 'drawer'" class="stage-drawer-wrap">
        <div class="drawer-stage">
          <div class="drawer-video">
            <div class="play-hud">
              <span class="play-badge"><i />Netflix · 81629304</span>
              <span class="play-badge muted">{{ language === "zh_CN" ? "双语字幕已就绪 · 人工" : "Bilingual ready · Human" }}</span>
            </div>
            <div class="subs">
              <span class="sub-line sub-1">Sometimes the quietest layer carries the whole scene.</span>
              <span class="sub-line sub-2">有时最安静的那一层扛着整场戏。</span>
            </div>
            <div class="play-bar">
              <button ref="drawerToggle" type="button" @click="toggleDrawer">
                ⚙ {{ drawerOpen ? (language === "zh_CN" ? "收起抽屉" : "Close drawer") : (language === "zh_CN" ? "展开设置抽屉" : "Open drawer") }}
              </button>
              <span>00:12 / 32:40</span>
              <span class="play-track"><b /></span>
              <span>1080p</span>
            </div>
          </div>

          <Transition
            name="drawer-sheet"
            :css="drawerMotionState.animate"
            appear
            @before-enter="beforeDrawerEnter"
            @before-leave="beforeDrawerLeave"
            @after-leave="afterDrawerLeave"
          >
            <aside v-show="drawerOpen" class="drawer-sheet" :style="drawerMotionStyle" :aria-hidden="!drawerOpen" :inert="!drawerOpen">
              <iframe
                v-if="drawerMotionState.mounted"
                ref="drawerFrame"
                :key="drawerUrl"
                :src="drawerUrl"
                class="frame-drawer"
                :title="language === 'zh_CN' ? '播放器设置抽屉' : 'Player settings drawer'"
              />
            </aside>
          </Transition>
        </div>
      </section>

      <!-- 3. 播放器叠加层（真实快捷菜单 / 提示卡与胶囊 / 原生整合） -->
      <section v-else-if="surface === 'player'" class="stage-player-wrap">
        <div class="sub-bar">
          <button
            type="button"
            class="sub-btn"
            :aria-pressed="playerSub === 'menu'"
            @click="playerSub = 'menu'"
          >
            {{ language === "zh_CN" ? "快捷菜单 (Panel.vue)" : "Quick Menu (Panel.vue)" }}
          </button>
          <button
            type="button"
            class="sub-btn"
            :aria-pressed="playerSub === 'prompts'"
            @click="playerSub = 'prompts'"
          >
            {{ language === "zh_CN" ? "提示卡 / 胶囊 / 引导 (Prompts.vue)" : "Prompts / Pill / Coach" }}
          </button>
          <button
            type="button"
            class="sub-btn"
            :aria-pressed="playerSub === 'native'"
            @click="playerSub = 'native'"
          >
            {{ language === "zh_CN" ? "原生菜单整合 (Native)" : "Native Menu Integration" }}
          </button>
        </div>
        <div class="stage-box stage-player">
          <iframe
            :key="playerUrl"
            :src="playerUrl"
            class="frame-full"
            :title="language === 'zh_CN' ? '播放器叠加层' : 'Player overlay'"
          />
        </div>
      </section>

      <!-- 4. 欢迎页（真实 onboarding/App.vue） -->
      <section v-else-if="surface === 'onboarding'" class="stage-player-wrap">
        <div class="sub-bar">
          <button
            type="button"
            class="sub-btn"
            :aria-pressed="partialSiteAccess"
            @click="partialSiteAccess = true"
          >
            {{ language === "zh_CN" ? "内置站点部分授权" : "Some built-in sites allowed" }}
          </button>
          <button
            type="button"
            class="sub-btn"
            :aria-pressed="!partialSiteAccess"
            @click="partialSiteAccess = false"
          >
            {{ language === "zh_CN" ? "内置站点已授权" : "All built-in sites allowed" }}
          </button>
        </div>
        <div class="stage-box stage-onboarding">
          <iframe
            :key="onboardingUrl"
            :src="onboardingUrl"
            class="frame-full"
            :title="language === 'zh_CN' ? '欢迎页' : 'Onboarding'"
          />
        </div>
      </section>

      <!-- 5. 工具栏弹窗（真实 popup/App.vue，固定 300px） -->
      <section v-else class="stage-popup-wrap">
        <div class="popup-chrome">
          <div class="popup-bar">
            <span class="popup-url">netflix.com/watch/81629304</span>
            <span class="popup-badge">300px</span>
          </div>
          <iframe
            :key="popupUrl"
            :src="popupUrl"
            class="frame-popup"
            :title="language === 'zh_CN' ? '工具栏弹窗' : 'Toolbar popup'"
          />
        </div>
      </section>
    </div>
  </BlThemeRoot>
</template>

<style scoped>
.studio-root {
  min-height: 100vh;
}
.studio {
  max-width: 1240px;
  margin: 0 auto;
  padding: 18px 20px 40px;
  display: grid;
  gap: 16px;
}
.studio-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--bl2-ref-radius-xl);
  border: 1px solid var(--bl2-rule);
  background-color: var(--bl2-surface);
  background-image: var(--bl2-dots), var(--bl2-surface-grad);
  background-size: 14px 14px, 100% 100%;
  box-shadow: var(--bl2-shadow);
}
.studio-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.studio-title strong {
  display: block;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.2;
}
.studio-title small {
  display: block;
  margin-top: 3px;
  font: 500 10.5px / 1 var(--bl2-font-mono);
  color: var(--bl2-muted);
}
.surf-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background-color: var(--bl2-inset);
  background-image: var(--bl2-well-grad);
  box-shadow: var(--bl2-well-shadow);
}
.surf-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 7px;
  padding: 7px 12px;
  font: 600 12.5px / 1 var(--bl2-font-sans);
  color: var(--bl2-muted);
  cursor: pointer;
  transition: background-color 130ms var(--bl2-ease), color 130ms var(--bl2-ease), box-shadow 130ms var(--bl2-ease);
}
.surf-tab:hover {
  color: var(--bl2-fg);
}
.surf-tab[aria-selected="true"] {
  color: var(--bl2-fg);
  border-color: var(--bl2-key-border);
  background-color: var(--bl2-secondary-control);
  background-image: var(--bl2-key-grad);
  box-shadow: var(--bl2-key-shadow);
}
.studio-tools {
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.tool-btn,
.tool-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 11px;
  border-radius: var(--bl2-ref-radius-sm);
  border: 1px solid var(--bl2-key-border);
  background-color: var(--bl2-secondary-control);
  background-image: var(--bl2-key-grad);
  box-shadow: var(--bl2-key-shadow);
  color: var(--bl2-fg);
  font: 700 12px / 1 var(--bl2-font-sans);
  text-decoration: none;
  cursor: pointer;
}
.tool-link {
  color: var(--bl2-action-fg);
}

.stage-box {
  border-radius: var(--bl2-ref-radius-xl);
  border: 1px solid var(--bl2-rule);
  overflow: hidden;
  background-color: var(--bl2-surface);
  box-shadow: var(--bl2-shadow);
}
.stage-settings {
  height: min(82vh, 840px);
}
.stage-player {
  height: min(76vh, 740px);
}
.stage-onboarding {
  height: min(78vh, 720px);
}
.frame-full {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.stage-player-wrap {
  display: grid;
  gap: 10px;
}
.sub-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sub-btn {
  appearance: none;
  min-height: 32px;
  padding: 0 12px;
  border-radius: var(--bl2-ref-radius-md);
  border: 1px solid var(--bl2-key-border);
  background-color: var(--bl2-surface);
  background-image: var(--bl2-surface-grad);
  color: var(--bl2-muted);
  font: 600 12px / 1 var(--bl2-font-sans);
  cursor: pointer;
}
.sub-btn[aria-pressed="true"] {
  border-color: var(--bl2-ref-amber);
  background-color: var(--bl2-ref-amber);
  background-image: var(--bl2-amber-grad);
  color: var(--bl2-ref-amber-on);
}

.drawer-stage {
  position: relative;
  border-radius: var(--bl2-ref-radius-xl);
  overflow: hidden;
  border: 1px solid var(--bl2-rule);
  aspect-ratio: 16 / 9;
  min-height: 540px;
  background: radial-gradient(120% 90% at 70% 12%, #243347 0%, #121a26 46%, #080c12 100%);
  box-shadow: var(--bl2-shadow);
}
.drawer-video {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
.play-hud {
  display: flex;
  gap: 8px;
  padding: 14px 16px;
}
.play-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgb(15 21 31 / 86%);
  border: 1px solid rgb(186 212 240 / 18%);
  color: #eef3f8;
  font: 600 11px / 1 var(--bl2-font-sans);
}
.play-badge i {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--bl2-ref-amber);
}
.play-badge.muted {
  color: #b5a791;
}
.subs {
  margin-top: auto;
  margin-bottom: 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 0 24px;
}
.sub-line {
  padding: 4px 12px;
  border-radius: 8px;
  background: rgb(6 8 12 / 55%);
  color: #fff;
  font-weight: 700;
  text-align: center;
  text-shadow: -1px -1px 0 #09090b, 1px -1px 0 #09090b, -1px 1px 0 #09090b, 1px 1px 0 #09090b;
}
.sub-1 { font-size: 20px; }
.sub-2 { font-size: 24px; color: #e8b355; }
.play-bar {
  height: 44px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 14px;
  background: linear-gradient(180deg, rgb(10 9 8 / 10%), rgb(8 7 6 / 86%));
  color: #f5f0e7;
  font-size: 12px;
}
.play-bar button {
  appearance: none;
  border: 0;
  background: rgb(245 240 231 / 14%);
  color: #f5f0e7;
  border-radius: 7px;
  height: 28px;
  padding: 0 10px;
  font: 600 11.5px / 1 var(--bl2-font-sans);
  cursor: pointer;
}
.play-track {
  flex: 1;
  height: 3px;
  border-radius: 999px;
  background: rgb(245 240 231 / 22%);
  position: relative;
}
.play-track b {
  position: absolute;
  inset: 0 auto 0 0;
  width: 38%;
  border-radius: 999px;
  background-image: linear-gradient(90deg, var(--bl2-ref-amber-bot), var(--bl2-ref-amber-top));
}
.drawer-sheet {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(405px, 100%);
  box-shadow: -1px 0 0 rgb(224 156 59 / 30%), -16px 0 44px rgb(0 0 0 / 45%);
  z-index: 4;
  pointer-events: auto;
  --drawer-slide: 24px;
}
@media (max-width: 980px) { .drawer-sheet { --drawer-slide: 100%; } }
.drawer-sheet-enter-active,
.drawer-sheet-appear-active,
.drawer-sheet-leave-active {
  transition: transform var(--drawer-motion-duration) var(--drawer-motion-easing), opacity var(--drawer-motion-duration) var(--drawer-motion-easing);
}
.drawer-sheet-enter-from,
.drawer-sheet-appear-from,
.drawer-sheet-leave-to {
  opacity: 0;
  transform: translateX(var(--drawer-slide));
}
@media (prefers-reduced-motion: reduce) {
  .drawer-sheet-enter-active,
  .drawer-sheet-appear-active,
  .drawer-sheet-leave-active { transition-duration: 0ms; }
}
.frame-drawer {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.stage-popup-wrap {
  display: grid;
  place-items: center;
  padding: 24px 0 48px;
}
.popup-chrome {
  display: grid;
  gap: 12px;
  justify-items: center;
  padding: 20px 28px 28px;
  border-radius: var(--bl2-ref-radius-xl);
  border: 1px dashed var(--bl2-rule);
  background-color: color-mix(in srgb, var(--bl2-inset) 40%, var(--bl2-surface));
}
.popup-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 300px;
  font: 500 11px / 1 var(--bl2-font-mono);
  color: var(--bl2-muted);
}
.popup-badge {
  padding: 3px 7px;
  border-radius: 999px;
  border: 1px solid var(--bl2-rule);
}
.frame-popup {
  display: block;
  width: 300px;
  height: 248px;
  border: 0;
  border-radius: var(--bl2-ref-radius-lg);
  overflow: hidden;
  box-shadow: var(--bl2-shadow);
}
</style>
