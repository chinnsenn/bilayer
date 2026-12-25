<script setup lang="ts">
import { computed, type Ref } from "vue";
import { useTranslation } from "i18next-vue";
import type { ActiveTranslationBlock } from "../../../../extension/src/diagnosticsTypes";
import { liveTimecode } from "./translationLive";

const props = defineProps<{ block: ActiveTranslationBlock; channel: number; clock: { now: Ref<number> } }>();
const { t } = useTranslation();
const waiting = computed(() => props.block.stage === "waiting_first");
const repairing = computed(() => props.block.stage === "repairing");
const steps = computed(() => [
  { key: "sent", label: "translationLiveStepSent", state: "done" },
  { key: "first", label: "translationLiveStepWait", state: waiting.value ? "now" : "done" },
  { key: "receive", label: repairing.value ? "translationLiveStepRepair" : "translationLiveStepReceive", state: waiting.value ? "pending" : "now" },
  { key: "write", label: "translationLiveStepWrite", state: "pending" },
]);
const elapsed = computed(() => (Math.max(0, props.clock.now.value - props.block.startedAt) / 1000).toFixed(1));
const progressText = computed(() => t("translationLiveAccepted", { count: props.block.expected, p1: props.block.accepted, p2: props.block.expected }));
</script>

<template>
  <div class="req-card-shell is-active" :data-stage="block.stage">
    <article class="req-card">
      <div class="req-top">
        <div class="req-id-group">
          <span class="live-chip" :data-tone="repairing ? 'amber' : 'coral'">{{ t("translationLiveRequestNumber", { p1: channel }) }}</span>
          <span class="req-range">{{ liveTimecode(block.startMs) }} – {{ liveTimecode(block.endMs) }}</span>
        </div>
        <span class="req-elapsed">{{ t("translationLiveElapsed", { p1: elapsed }) }}</span>
      </div>
      <ol class="step-track" role="list" :aria-label="t('translationLiveLifecycle')">
        <li v-for="step in steps" :key="step.key" class="step-node" :class="`is-${step.state}`"
          :aria-current="step.state === 'now' ? 'step' : undefined">
          <span class="step-bar" aria-hidden="true"><span class="step-bar-fill" /></span>
          <span class="step-label">{{ t(step.label) }}</span>
        </li>
      </ol>
      <div class="cue-cells" role="progressbar" :aria-label="t('translationLiveCueProgress')"
        :aria-valuemax="block.expected" :aria-valuenow="block.accepted" :aria-valuetext="progressText">
        <span v-for="cell in block.expected" :key="cell" class="cue-cell" aria-hidden="true"
          :class="cell <= block.accepted ? 'is-done' : repairing ? 'is-repair' : cell === block.accepted + 1 ? 'is-now' : undefined" />
      </div>
      <div class="req-foot">
        <span>{{ block.firstLineMs == null ? t('translationLiveWaitingFirstLine') : t('translationLiveFirstLine', { p1: block.firstLineMs }) }}</span>
        <span>{{ progressText }}</span>
      </div>
    </article>
  </div>
</template>
