<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { LiveTranslationCuePreview, PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { TRANSLATION_PREFETCH_REFILL_MS } from "../../../../extension/src/translationBlockLimits";
import { formatTranslatedAhead } from "./currentPlayback";
import TranslationLiveCue from "./TranslationLiveCue.vue";
import TranslationLiveRail from "./TranslationLiveRail.vue";
import { cueStatus, liveStatusKey, liveTone } from "./translationLive";
import "./translation-live.css";

const props = defineProps<{
  state: PlaybackDiagnosticsState;
  cues: readonly LiveTranslationCuePreview[];
  videoLabel?: string;
}>();
const { t, i18next } = useTranslation();
const latest = computed(() => props.cues[0]);
const recent = ref(false);
let expiry: ReturnType<typeof setTimeout> | undefined;

// Keep a completed cue visible briefly after live updates settle. Polling fresh objects
// for the same cue must not extend its time on screen.
watch(() => [latest.value?.key, latest.value?.status, props.state.inFlight > 0] as const,
  ([key, status, running], previous) => {
    if (previous && key === previous[0] && status === previous[1] && running === previous[2]) return;
    clearTimeout(expiry);
    recent.value = Boolean(key);
    if (key && !running && (status === "ready" || status === "cached")) {
      expiry = setTimeout(() => { recent.value = false; }, 5_000);
    } else if (!running) {
      recent.value = false;
    }
  }, { immediate: true });
onBeforeUnmount(() => clearTimeout(expiry));

const focus = computed(() => props.state.inFlight > 0 || recent.value ? latest.value : undefined);
const tone = computed(() => liveTone(props.state));
const aheadMs = computed(() => props.state.translatedAheadMs);
const ahead = computed(() => formatTranslatedAhead(aheadMs.value, i18next.language) || "—");
const seconds = computed(() => aheadMs.value == null ? "—" : Math.floor(aheadMs.value / 1000));
const bufferReady = computed(() => (aheadMs.value ?? 0) >= TRANSLATION_PREFETCH_REFILL_MS);
const chipLabel = computed(() => {
  if (props.state.inFlight === 0 && !bufferReady.value) return t("translationLiveNoActive");
  const key = liveStatusKey(props.state);
  return key === "translationLiveInFlight"
    ? t("translationLiveInFlight", { count: props.state.inFlight, p1: props.state.inFlight })
    : t(key);
});
const cueStatusLabel = computed(() => {
  if (props.state.inFlight > 0) {
    const key = liveStatusKey(props.state);
    return key === "translationLiveInFlight"
      ? t("translationLiveInFlight", { count: props.state.inFlight, p1: props.state.inFlight })
      : t(key);
  }
  return t(bufferReady.value ? "translationLiveBufferReady" : "translationLiveNoActive");
});
</script>

<template>
  <div class="pb-live-zone">
    <div class="pb-live-meta">
      <span v-if="videoLabel" class="pb-video-name">{{ videoLabel }}</span>
      <div class="pb-live-right">
        <span class="live-chip" :data-tone="tone">{{ chipLabel }}</span>
        <span class="pb-ahead-num">{{ t("diagnosticsPlaybackBufferValue", { p1: ahead }) }}</span>
      </div>
    </div>
    <TranslationLiveRail :state="state" />
    <div class="card-live-cue-shell" :data-tone="state.inFlight > 0 ? tone : focus && cueStatus[focus.status].tone"
      :class="{ 'is-active': state.inFlight > 0 || focus?.status === 'cached' }">
      <TranslationLiveCue v-if="focus" :key="focus.key" :cue="focus" />
      <div v-else class="card-live-cue">
        <div class="card-cue-head">
          <span class="card-cue-status" :data-tone="tone">{{ cueStatusLabel }}</span>
          <span>{{ t("translationLiveSecondsAhead", { p1: seconds }) }}</span>
        </div>
        <p class="card-cue-en">{{ t(bufferReady && state.inFlight === 0 ? 'translationLiveIdleHint' : state.inFlight > 0 ? 'translationLiveStreamEmpty' : 'translationLiveBelowThreshold') }}</p>
      </div>
    </div>
  </div>
</template>
