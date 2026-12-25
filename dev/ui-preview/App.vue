<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import { loadSoftFonts } from "@/components/soft/fonts";
import type { ThemePreference } from "@/components/soft/theme";
import geist400 from "@/assets/fonts/geist-mono-400.woff2?url";
import geist500 from "@/assets/fonts/geist-mono-500.woff2?url";
import jakarta500 from "@/assets/fonts/plus-jakarta-sans-500.woff2?url";
import jakarta700 from "@/assets/fonts/plus-jakarta-sans-700.woff2?url";
import ShadowFixture from "./ShadowFixture.vue";
import ControlExamples from "./ControlExamples.vue";
import VideoExamples from "./VideoExamples.vue";
import SurfaceExamples from "./SurfaceExamples.vue";
import RedesignContainer from "./redesign/RedesignContainer.vue";
import { words, language, theme, width, state, query, palette, typeSamples, typeClasses, type Language } from "./fixtures";
import { LOCALE_ENTRIES } from "../../extension/src/localeRegistry";
import { previewTranslator } from "./locale";
const currentLanguage = ref<string>(language);
const fixtureLanguage = computed<Language>(() => currentLanguage.value === "zh_CN" ? "zh_CN" : "en");
const previewLanguages = [...LOCALE_ENTRIES.map((entry) => ({ value: entry.id, label: entry.autonym })), { value: "pseudo", label: "Pseudo (test)" }];
const currentTheme = ref<ThemePreference>(theme);
const currentWidth = ref(width);
const currentState = ref(state);
const fontMode = ref(query.get("fonts") === "fallback" ? "fallback" : "local");
const currentTab = ref(query.get("tab") === "redesign" ? "redesign" : "gallery");
const currentSubtab = ref(query.get("subtab") ?? "appearance-a");
const text = computed(() => currentLanguage.value === "zh_CN" ? words.zh_CN : words.en);
const framed = query.has("frame");
const fontState = ref("loading");
const fontCount = ref(0);
const sample = computed(() => currentState.value === "long" ? text.value.long : text.value.sample);
const frameUrl = computed(() => {
  const params = new URLSearchParams({
    frame: "1",
    language: currentLanguage.value,
    theme: currentTheme.value,
    width: String(currentWidth.value),
    state: currentState.value,
    fonts: fontMode.value,
  });
  if (currentTab.value === "redesign") {
    params.set("tab", "redesign");
    if (currentSubtab.value) params.set("subtab", currentSubtab.value);
  }
  return `/?${params}`;
});
const fontLabel = computed(() => fontState.value === "fallback" ? text.value.fallback : fontState.value === "loaded" ? text.value.loaded : fontState.value === "failed" ? text.value.failed : text.value.loading);
async function fonts() {
  if (fontMode.value === "fallback") { fontState.value = "fallback"; return; }
  fontState.value = "loading";
  try {
    const absolute = {
      geistMono400: new URL(geist400, location.href).href, geistMono500: new URL(geist500, location.href).href,
      plusJakartaSans500: new URL(jakarta500, location.href).href, plusJakartaSans700: new URL(jakarta700, location.href).href,
    };
    const loaded = await loadSoftFonts(document, currentLanguage.value, absolute);
    // 真实实例和探针重复调用仍共享 Promise/FontFaceSet。
    await loadSoftFonts(document, currentLanguage.value, absolute);
    fontCount.value = loaded.filter((face) => face.status === "loaded").length;
    fontState.value = "loaded";
  } catch { fontState.value = "failed"; }
}
watch([currentLanguage, currentTheme, currentWidth, currentState, fontMode, currentTab, currentSubtab], async () => {
  const url = new URL(frameUrl.value, location.href);
  if (!framed) url.searchParams.delete("frame");
  history.replaceState(null, "", url);
  await previewTranslator.changeLanguage(currentLanguage.value);
  document.documentElement.lang = currentLanguage.value.replace("_", "-");
  await fonts();
});
onMounted(() => {
  document.documentElement.lang = currentLanguage.value.replace("_", "-");
  void fonts();
  window.addEventListener("message", (event) => {
    if (event.data && typeof event.data === "object" && event.data.type === "subtab-change") {
      if (typeof event.data.subtab === "string") {
        currentSubtab.value = event.data.subtab;
        const url = new URL(location.href);
        url.searchParams.set("subtab", event.data.subtab);
        history.replaceState(null, "", url);
      }
    }
  });
});
</script>
<template>
  <BlThemeRoot :theme="currentTheme" :lang="currentLanguage" class="preview-root" :data-font-mode="fontMode">
    <main data-bilayer-ui-preview-only :data-state="currentState">
      <template v-if="!framed">
        <h1 class="text-bl2-headline-md" data-bl2-type>{{ text.title }}</h1>
        <div class="preview-toolbar">
          <label>{{ text.language }} <select v-model="currentLanguage" :aria-label="text.language"><option v-for="item in previewLanguages" :key="item.value" :value="item.value">{{ item.label }}</option></select></label>
          <label>{{ text.theme }} <select v-model="currentTheme" :aria-label="text.theme"><option>auto</option><option>light</option><option>dark</option></select></label>
          <label>{{ text.viewport }} <select v-model="currentWidth" :aria-label="text.viewport"><option v-for="size in [320,390,680,1280]" :key="size" :value="size">{{ size }}</option></select></label>
          <label>{{ text.state }} <select v-model="currentState" :aria-label="text.state"><option v-for="item in ['default','disabled','error','long']" :key="item">{{ item }}</option></select></label>
          <label>{{ text.fonts }} <select v-model="fontMode" :aria-label="text.fonts"><option value="local">{{ text.local }}</option><option value="fallback">{{ text.fallback }}</option></select></label>
          <label>
            {{ currentLanguage === 'zh_CN' ? '分页' : 'View' }}
            <select v-model="currentTab" :aria-label="currentLanguage === 'zh_CN' ? '分页' : 'View'">
              <option value="gallery">{{ currentLanguage === 'zh_CN' ? '组件库画廊 (Gallery)' : 'Gallery' }}</option>
              <option value="redesign">{{ currentLanguage === 'zh_CN' ? '重构原型 (Redesign)' : 'Redesign' }}</option>
            </select>
          </label>
          <a href="/surfaces.html" class="rounded border border-bl2-control-border bg-bl2-surface px-3 py-1 text-xs font-bold text-bl2-action-fg no-underline">
            {{ currentLanguage === 'zh_CN' ? '五界面实景预览 →' : '5-Surface Preview →' }}
          </a>
          <a :href="`/translation-live.html?language=${currentLanguage}`" class="rounded border border-bl2-control-border bg-bl2-surface px-3 py-1 text-xs font-bold text-bl2-action-fg no-underline">
            {{ currentLanguage === 'zh_CN' ? '翻译实况预览' : 'Translation Live Preview' }}
          </a>
        </div>
        <iframe :title="text.viewport" :src="frameUrl" :style="{ width: `${currentWidth}px` }" />
      </template>
      <template v-else>
        <div class="flex items-center justify-between border-b border-bl2-rule pb-3">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="rounded px-3 py-1 text-sm font-bold transition-colors"
              :class="currentTab === 'gallery'
                ? 'bg-bl2-action text-bl2-action-on'
                : 'bg-bl2-surface text-bl2-muted hover:text-bl2-fg border border-bl2-control-border'"
              @click="currentTab = 'gallery'"
            >
              {{ currentLanguage === 'zh_CN' ? '组件库与规范 (Gallery)' : 'Component Gallery' }}
            </button>
            <button
              type="button"
              class="rounded px-3 py-1 text-sm font-bold transition-colors"
              :class="currentTab === 'redesign'
                ? 'bg-bl2-action text-bl2-action-on'
                : 'bg-bl2-surface text-bl2-muted hover:text-bl2-fg border border-bl2-control-border'"
              @click="currentTab = 'redesign'"
            >
              {{ currentLanguage === 'zh_CN' ? '审计 B 批重构原型 (Redesign)' : 'Redesign Prototypes' }}
            </button>
          </div>
          <span class="text-xs text-bl2-muted font-mono">Bilayer Dev Preview</span>
        </div>
        <template v-if="currentTab === 'redesign'">
          <RedesignContainer v-model:subtab="currentSubtab" />
        </template>
        <template v-else>
          <h1 data-testid="page-title" class="text-bl2-headline-lg" data-bl2-type>{{ text.title }}</h1>
        <p data-testid="font-status" :data-status="fontState" :data-loaded="fontCount">{{ text.fonts }}: {{ fontLabel }}</p>
        <section :aria-label="text.palette">
          <h2 class="text-bl2-headline-md" data-bl2-type>{{ text.palette }}</h2>
          <div class="swatches">
            <figure v-for="color in palette" :key="color">
              <div class="swatch" :data-swatch="color" :style="{ background: `var(--bl2-ref-${color})` }" />
              <figcaption class="text-bl2-mono font-bl2-mono">{{ color }}</figcaption>
            </figure>
          </div>
        </section>
        <section :aria-label="text.typography">
          <h2 class="text-bl2-headline-md" data-bl2-type>{{ text.typography }}</h2>
          <p v-for="type in typeSamples" :key="type" :data-bl2-type="type" :class="typeClasses[type]">{{ type === 'meta' ? text.meta : type === 'mono' ? 'https://api.example.invalid/v1 · endpoint/model-without-breaks-0123456789' : sample }}</p>
          <p lang="ja" data-bl2-type="headline-lg" class="text-bl2-headline-lg">まだ三日ある。諦めるわけにはいかない。</p>
        </section>
        <section :aria-label="text.geometry">
          <h2 class="text-bl2-headline-md" data-bl2-type>{{ text.geometry }}</h2>
          <div class="geometry bg-bl2-surface border-bl2-control-border rounded-bl2-lg shadow-bl2-surface" data-testid="page-surface">
            <p class="text-bl2-body">{{ text.page }}</p>
            <p data-testid="success" class="text-bl2-success status-success">{{ text.success }}</p>
            <p data-testid="warning" class="text-bl2-warning status-warning">{{ text.warning }}</p>
            <p data-testid="error" class="text-bl2-error status-error">{{ text.error }}</p>
            <div class="density"><span data-density="button">36px</span><span data-density="select">36px</span><span data-density="target">44px</span></div>
            <div class="spacing"><span v-for="size in ['xxs','xs','sm','md','lg','xl','xxl','xxxl']" :key="size" :style="{ width: `var(--bl2-ref-space-${size})` }" /></div>
            <div class="radii"><span v-for="radius in ['sm','md','lg','xl','full']" :key="radius" :style="{ borderRadius: `var(--bl2-ref-radius-${radius})` }">{{ radius }}</span></div>
          </div>
        </section>
        <ControlExamples :language="fixtureLanguage" :state="currentState" />
        <SurfaceExamples :language="fixtureLanguage" :state="currentState" />
        <VideoExamples :language="fixtureLanguage" :long="currentState === 'long'" />
        <BlThemeRoot surface="video" :theme="currentTheme" :lang="currentLanguage" data-testid="page-video">
          <section class="geometry bg-bl2-surface text-bl2-fg rounded-bl2-xl shadow-bl2-surface" :aria-label="text.video" data-testid="video-surface">
            <h2 class="text-bl2-headline-md" data-bl2-type>{{ text.video }}</h2><p class="text-bl2-meta bl2-meta" data-bl2-type="meta">{{ text.meta }}</p><p>{{ sample }}</p>
            <ControlExamples data-testid="video-controls" :language="fixtureLanguage" :state="currentState" />
            <SurfaceExamples :language="fixtureLanguage" :state="currentState" video />
          </section>
        </BlThemeRoot>
        <ShadowFixture :language="fixtureLanguage" :theme="currentTheme" :disabled="currentState === 'disabled'" :long="currentState === 'long'" />
      </template>
        </template>
    </main>
  </BlThemeRoot>
</template>
<style scoped>
.preview-root { min-height: 100vh; padding: 16px; overflow-wrap: anywhere; }
main, section { display: grid; gap: 16px; min-width: 0; }
main { max-width: 1280px; }
.preview-toolbar { display: flex; flex-wrap: wrap; gap: 16px; }
label { display: grid; gap: 4px; }
select { min-height: var(--bl2-target); padding: 4px 8px; background: var(--bl2-surface); color: var(--bl2-fg); border: 1px solid var(--bl2-control-border); border-radius: var(--bl2-ref-radius-md); }
iframe { box-sizing: content-box; height: 900px; border: 1px solid var(--bl2-rule); display: block; max-width: none; }
.swatches { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 12px; }
figure { margin: 0; }
.swatch { height: 48px; border: 1px solid var(--bl2-control-border); border-radius: var(--bl2-ref-radius-sm); }
.geometry { border: 1px solid var(--bl2-control-border); padding: 16px; display: grid; gap: 12px; min-width: 0; }
.status-success { background: var(--bl2-status-success-soft); }
.status-warning { background: var(--bl2-status-warning-soft); }
.status-error { background: var(--bl2-status-error-soft); }
.density, .spacing, .radii { display: flex; flex-wrap: wrap; gap: 8px; align-items: start; }
.density span { display: grid; place-items: center; border: 1px solid var(--bl2-control-border); padding: 0 8px; }
[data-density="button"] { min-height: var(--bl2-button-height); }
[data-density="select"] { min-height: var(--bl2-select-height); }
[data-density="target"] { min-height: var(--bl2-target); min-width: var(--bl2-target); }
.spacing span { height: 8px; background: var(--bl2-action-fg); }
.radii span { padding: 8px; border: 1px solid var(--bl2-control-border); }
[data-font-mode="fallback"] { --bl2-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
</style>
