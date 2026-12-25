<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { LiveTranslationCuePreview, PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { TRANSLATION_MAX_IN_FLIGHT, TRANSLATION_PREFETCH_REFILL_MS } from "../../../../extension/src/translationBlockLimits";
import BlDialog from "@/components/soft/BlDialog.vue";
import TranslationLiveCue from "./TranslationLiveCue.vue";
import TranslationLiveRail from "./TranslationLiveRail.vue";
import TranslationLiveRequest from "./TranslationLiveRequest.vue";
import { liveStatusKey, liveTone } from "./translationLive";
import "./translation-live.css";

const props = defineProps<{
  state: PlaybackDiagnosticsState;
  cues: readonly LiveTranslationCuePreview[];
  subtitle?: string;
  returnFocus?: HTMLElement | null;
  fallbackFocus?: HTMLElement | null;
}>();
const open = defineModel<boolean>("open", { required: true });
const { t } = useTranslation();
const frozen = shallowRef<{ state: PlaybackDiagnosticsState; cues: readonly LiveTranslationCuePreview[]; subtitle?: string }>();
const shownState = computed(() => frozen.value?.state ?? props.state);
const shownCues = computed(() => (frozen.value?.cues ?? props.cues).slice(0, 4));
const shownSubtitle = computed(() => (frozen.value ? frozen.value.subtitle : props.subtitle) || t("translationLiveDescription"));
const blocks = computed(() => shownState.value.activeBlocks?.slice(0, TRANSLATION_MAX_IN_FLIGHT) ?? []);
const tone = computed(() => liveTone(shownState.value));
const aheadSeconds = computed(() => shownState.value.translatedAheadMs == null ? null : Math.floor(shownState.value.translatedAheadMs / 1000));
const bufferReady = computed(() => (shownState.value.translatedAheadMs ?? 0) >= TRANSLATION_PREFETCH_REFILL_MS);
const firstLine = computed(() => shownState.value.avgFirstLineMs == null ? "—" : t("translationLiveMilliseconds", { p1: Math.round(shownState.value.avgFirstLineMs) }));
const statusKey = computed(() => shownState.value.inFlight === 0 && !bufferReady.value ? "translationLiveNoActive" : liveStatusKey(shownState.value));
const statusLabel = computed(() => statusKey.value === "translationLiveInFlight"
  ? t("translationLiveInFlight", { count: shownState.value.inFlight, p1: shownState.value.inFlight })
  : t(statusKey.value));

const clock = { now: ref(Date.now()) };
const visible = ref(false);
function updateVisibility() { visible.value = !document.hidden; }
onMounted(() => {
  document.addEventListener("visibilitychange", updateVisibility);
  updateVisibility();
});
onBeforeUnmount(() => document.removeEventListener("visibilitychange", updateVisibility));
watch(() => open.value && visible.value && !frozen.value && blocks.value.length > 0,
  (running, _, onCleanup) => {
    if (!running) return;
    const tick = () => { clock.now.value = Date.now(); };
    tick();
    const timer = setInterval(tick, 100);
    onCleanup(() => clearInterval(timer));
  }, { flush: "sync" });
watch(open, (isOpen) => { if (isOpen) frozen.value = undefined; });

function togglePause() {
  if (frozen.value) {
    frozen.value = undefined;
  } else {
    clock.now.value = Date.now();
    frozen.value = {
      state: { ...props.state, activeBlocks: props.state.activeBlocks?.map((block) => ({ ...block })) },
      cues: props.cues.slice(0, 4).map((cue) => ({ ...cue })),
      subtitle: props.subtitle,
    };
  }
}

function restoreFocus(event: Event) {
  if (open.value) return;
  frozen.value = undefined;
  const target = props.returnFocus?.isConnected ? props.returnFocus : props.fallbackFocus;
  if (!target?.isConnected) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
}
</script>

<template>
  <BlDialog v-model:open="open" class="pb-live translation-live-modal" overlay-class="pb-live translation-live-overlay"
    :data-paused="frozen ? 'true' : undefined" aria-modal="true" :title="t('translationLiveTitle')"
    :description="shownSubtitle" :close-label="t('commonClose')" @close-auto-focus="restoreFocus">
    <template #heading-prefix>
      <span class="live-dot" :class="{ 'is-active': shownState.inFlight > 0 }" :data-tone="tone" aria-hidden="true" />
    </template>
    <template #header-actions>
      <span class="live-chip" :data-tone="tone">{{ statusLabel }}</span>
    </template>
    <template #close>
      <button type="button" class="live-key">{{ t("commonClose") }}</button>
    </template>
    <section class="live-pane" :aria-label="t('translationLiveRequests')">
      <div class="pane-head">
        <h3>{{ t("translationLiveRequests") }}</h3>
        <span>{{ t("translationLiveConcurrency", { p1: shownState.inFlight }) }}</span>
      </div>
      <div class="request-stack">
        <TranslationLiveRequest v-for="(block, index) in blocks" :key="block.blockId"
          :block="block" :channel="index + 1" :clock="clock" />
        <div v-if="!blocks.length" class="req-card-shell">
          <div class="req-card is-empty">
            <div class="req-top">
              <h4>{{ t(shownState.inFlight > 0 ? 'translationLiveRequestPending' : 'translationLiveNoActive') }}</h4>
              <span v-if="bufferReady && shownState.inFlight === 0" class="live-chip" data-tone="emerald">{{ t("translationLiveBufferSufficient") }}</span>
            </div>
            <p v-if="shownState.inFlight === 0" class="card-cue-en">{{ t(bufferReady ? 'translationLiveNoActiveHint' : 'translationLiveBelowThreshold', { p1: aheadSeconds }) }}</p>
          </div>
        </div>
      </div>
      <section class="buffer-vault-card" :aria-label="t('translationLiveBuffer')">
        <div class="vault-head">
          <h4 class="pane-head">{{ t("translationLiveBuffer") }}</h4>
          <span class="vault-big">{{ aheadSeconds ?? "—" }}<span class="vault-unit">{{ t("translationLiveSeconds") }}</span></span>
        </div>
        <TranslationLiveRail :state="shownState" expanded />
      </section>
    </section>
    <section class="live-pane live-pane--stream">
      <div class="pane-head">
        <h3>{{ t("translationLiveStream") }}</h3>
        <span>{{ t(frozen ? "translationLivePaused" : "translationLiveStreamPrivacy") }}</span>
      </div>
      <div class="stream-stage" role="region" :aria-label="t('translationLiveStream')" tabindex="0">
        <TransitionGroup name="live-lyric">
          <TranslationLiveCue v-for="(cue, index) in shownCues" :key="cue.key" :cue="cue" :depth="index" />
        </TransitionGroup>
        <p v-if="!shownCues.length" class="stream-empty">{{ t("translationLiveStreamEmpty") }}</p>
      </div>
    </section>
    <template #footer>
      <div class="kpi-row">
        <span>{{ t("translationLiveNewCues") }} <strong>{{ t("diagnosticsPlaybackSentenceCount", { count: shownState.newTranslatedCues ?? 0, p1: shownState.newTranslatedCues ?? 0 }) }}</strong></span>
        <span>{{ t("translationLiveCachedCues") }} <strong>{{ t("diagnosticsPlaybackSentenceCount", { count: shownState.cacheHits ?? 0, p1: shownState.cacheHits ?? 0 }) }}</strong></span>
        <span>{{ t("translationLiveAverageFirstLine") }} <strong>{{ firstLine }}</strong></span>
      </div>
      <div class="live-modal-actions">
        <span class="live-pause-note" role="status">{{ frozen ? t("translationLivePausedHint") : "" }}</span>
        <button type="button" class="live-key" @click="togglePause">{{ t(frozen ? "translationLiveResume" : "translationLivePause") }}</button>
      </div>
    </template>
  </BlDialog>
</template>
