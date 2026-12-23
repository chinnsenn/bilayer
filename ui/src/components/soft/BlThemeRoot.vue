<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, provide, ref } from "vue";
import { softThemeKey, type ThemePreference, type ThemeSurface } from "./theme";
const props = withDefaults(defineProps<{ surface?: ThemeSurface; theme?: ThemePreference; lang?: string }>(), { surface: "page", theme: "auto", lang: "en" });
const root = ref<HTMLElement | null>(null);
const portalTarget = ref<HTMLElement | null>(null);
const systemDark = ref(false);
const language = computed(() => props.lang.replaceAll("_", "-"));
const surface = computed(() => props.surface);
const resolved = computed(() => props.surface === "video" ? "dark" : props.theme === "auto" ? systemDark.value ? "dark" : "light" : props.theme);
provide(softThemeKey, { language, surface, theme: resolved, portalTarget });
let media: MediaQueryList | undefined;
function updateSystem() { systemDark.value = media?.matches ?? false; }
function trackKeyboard(event: KeyboardEvent) {
  if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  root.value?.setAttribute("data-keyboard", "");
}
function trackPointer() { root.value?.removeAttribute("data-keyboard"); }
onMounted(() => {
  media = root.value?.ownerDocument.defaultView?.matchMedia("(prefers-color-scheme: dark)");
  updateSystem();
  media?.addEventListener("change", updateSystem);
});
onBeforeUnmount(() => media?.removeEventListener("change", updateSystem));
</script>
<template>
  <div ref="root" data-bl2-root :data-bl2-surface="surface" :data-bl2-theme="resolved" :lang="language" @keydown.capture="trackKeyboard" @pointerdown.capture="trackPointer">
    <slot />
    <div ref="portalTarget" data-bl2-portal />
  </div>
</template>
