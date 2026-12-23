<script setup lang="ts">
import { computed } from "vue";
import { useTranslation } from "i18next-vue";
import type { PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { TRANSLATION_MAX_IN_FLIGHT, TRANSLATION_PREFETCH_WINDOW_MS } from "../../../../extension/src/translationBlockLimits";
import { liveTimecode } from "./translationLive";

const props = defineProps<{ state: PlaybackDiagnosticsState; expanded?: boolean }>();
const { t } = useTranslation();
const ready = computed(() => Math.min(1, (props.state.translatedAheadMs ?? 0) / TRANSLATION_PREFETCH_WINDOW_MS));
const batches = computed(() => (props.state.activeBlocks ?? []).slice(0, TRANSLATION_MAX_IN_FLIGHT).map((block) => {
  const left = Math.max(0, Math.min(94, (block.startMs - (props.state.playbackHeadMs ?? block.startMs)) / TRANSLATION_PREFETCH_WINDOW_MS * 100));
  const width = Math.max(5, Math.min(100 - left, (block.endMs - block.startMs) / TRANSLATION_PREFETCH_WINDOW_MS * 100));
  return {
    block,
    style: { left: `${left}%`, width: `${width}%` },
    progress: block.expected > 0 ? Math.min(1, block.accepted / block.expected) : 0,
  };
}));
</script>

<template>
  <div class="glass-rail-wrap">
    <div class="glass-rail" aria-hidden="true">
      <div class="glass-rail-threshold" />
      <div class="glass-rail-ready" :style="{ transform: `scaleX(${ready})` }" />
      <div v-for="batch in batches" :key="batch.block.blockId" class="glass-rail-batch"
        :data-stage="batch.block.stage" :style="batch.style">
        <div class="glass-rail-batch-fill" :style="{ transform: `scaleX(${batch.progress})` }" />
        <div class="glass-rail-batch-silk" />
      </div>
    </div>
    <div class="glass-rail-scale">
      <span>{{ t(expanded ? "translationLivePlayhead" : "translationLiveNow", { p1: liveTimecode(state.playbackHeadMs) }) }}</span>
      <span>{{ t(expanded ? "translationLiveAutoRefill" : "translationLiveThreshold") }}</span>
      <span>{{ t(expanded ? "translationLiveLimit" : "translationLiveWindow") }}</span>
    </div>
  </div>
</template>
