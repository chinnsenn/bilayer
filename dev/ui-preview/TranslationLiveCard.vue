<script setup lang="ts">
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import CurrentPlayback from "@/settings/usage/CurrentPlayback.vue";

const query = new URLSearchParams(location.search);
const drawer = query.get("width") === "405";
const reduced = query.get("motion") === "reduce";
const language = query.get("language") === "en" ? "en" : "zh-CN";
</script>

<template>
  <BlThemeRoot class="live-frame" :class="{ 'preview-reduced-motion': reduced }" :lang="language">
    <main :class="{ 'live-frame-drawer': drawer }">
      <CurrentPlayback :drawer="drawer" provider-name="OpenAI" provider-model="gpt-4.1-mini" />
    </main>
  </BlThemeRoot>
</template>

<style scoped>
.live-frame { min-height: 100dvh; padding-block: 24px; background: var(--bl2-page-glow), var(--bl2-canvas); }
main { width: min(720px, 100%); margin-inline: auto; }
.live-frame-drawer { width: min(405px, 100%); }
/* A preview switch cannot change the browser's OS media feature. */
.preview-reduced-motion :deep(*),
.preview-reduced-motion :deep(*::before),
.preview-reduced-motion :deep(*::after) {
  animation: none !important;
  transition-duration: 0s !important;
}
.preview-reduced-motion :deep(.lyric-card:is(.depth-1, .depth-2, .depth-3)) {
  opacity: 1;
  transform: none;
  background: var(--surface-elevated);
}
</style>
