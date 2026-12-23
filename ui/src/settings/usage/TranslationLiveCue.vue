<script setup lang="ts">
import { useTranslation } from "i18next-vue";
import type { LiveTranslationCuePreview } from "../../../../extension/src/diagnosticsTypes";
import { cueStatus, liveTimecode } from "./translationLive";

defineProps<{ cue: LiveTranslationCuePreview; depth?: number }>();
const { t } = useTranslation();
</script>

<template>
  <article :class="depth === undefined ? 'card-live-cue' : ['lyric-card', depth === 0 ? 'is-hero' : `depth-${depth}`]"
    :data-tone="cueStatus[cue.status].tone">
    <div :class="depth === undefined ? 'card-cue-head' : 'lyric-meta'">
      <span class="card-cue-status" :data-tone="cueStatus[cue.status].tone">{{ t(cueStatus[cue.status].label) }}</span>
      <span>{{ liveTimecode(cue.timeMs) }}</span>
    </div>
    <p :class="depth === undefined ? 'card-cue-en' : 'lyric-en'" dir="auto">{{ cue.sourceText }}</p>
    <div class="live-cue-slot">
      <Transition name="live-translation" :appear="depth === undefined || depth === 0">
        <p v-if="cue.translatedText !== null" :class="depth === undefined ? 'card-cue-zh' : 'lyric-zh'" dir="auto">{{ cue.translatedText }}</p>
      </Transition>
      <div v-if="cue.translatedText === null" class="liquid-wait">
        <span class="liquid-pill" aria-hidden="true" />
        <span>{{ t("translationLiveWaitingText") }}</span>
      </div>
    </div>
  </article>
</template>
