<script setup lang="ts">
import { computed, ref } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import { describeFailureGuidance, type FailureGuidanceAction, type FailureTrace } from "./services/diagnostics";

const props = withDefaults(defineProps<{ trace: FailureTrace; showAction?: boolean }>(), { showAction: false });
const emit = defineEmits<{ action: [kind: FailureGuidanceAction] }>();
const { t } = useTranslation();
const copyStatus = ref<"copied" | "failed" | null>(null);
const copyText = computed(() => JSON.stringify(props.trace, null, 2));
const guidance = computed(() => describeFailureGuidance(props.trace));
const displayCode = computed(() => [
  props.trace.errorCode,
  props.trace.providerErrorCode,
  props.trace.providerErrorType && props.trace.providerErrorType !== props.trace.providerErrorCode
    ? props.trace.providerErrorType
    : "",
].filter(Boolean).join(" · "));
const guidanceActionLabel = computed(() => {
  const kind = guidance.value?.action;
  if (kind === "change-model") return t("serviceChangeModel");
  if (kind === "open-ai-settings") return t("diagnosticsFixAiAction");
  return "";
});
async function copyDetails(): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) {
    copyStatus.value = "failed";
    return;
  }
  try {
    await clipboard.writeText(copyText.value);
    copyStatus.value = "copied";
  } catch {
    copyStatus.value = "failed";
  }
}
</script>

<template>
  <div class="service-failure-controls">
    <div class="service-failure-log">
      <div class="service-failure-header">
        <strong class="service-failure-title">{{ t("serviceTestLog") }}</strong>
        <BlButton variant="secondary" size="sm" @click="copyDetails">
          {{ t("serviceTestLogCopy") }}
        </BlButton>
      </div>
      <div v-if="guidance" class="service-failure-summary">
        <div class="service-failure-summary-copy">
          <div class="service-failure-summary-head">
            <code v-if="trace.status !== undefined" class="service-failure-status-badge">HTTP {{ trace.status }}</code>
            <strong class="service-failure-summary-title">{{ t(guidance.titleKey) }}</strong>
          </div>
          <p class="service-failure-hint">{{ t(guidance.hintKey) }}</p>
        </div>
        <BlButton
          v-if="showAction && guidance.action"
          variant="primary"
          size="sm"
          @click="emit('action', guidance.action)"
        >
          {{ guidanceActionLabel }}
        </BlButton>
      </div>
      <dl class="service-failure-facts">
        <div>
          <dt>{{ t("serviceTestLogCode") }}</dt>
          <dd><code>{{ displayCode }}</code></dd>
        </div>
        <div v-if="trace.status !== undefined">
          <dt>{{ t("serviceTestLogStatus") }}</dt>
          <dd><code>{{ trace.status }}</code></dd>
        </div>
        <div v-if="trace.requestCount !== undefined">
          <dt>{{ t("serviceTestLogRequests") }}</dt>
          <dd><code>{{ trace.requestCount }}</code></dd>
        </div>
        <div v-if="trace.contentType">
          <dt>{{ t("serviceTestLogContentType") }}</dt>
          <dd><code>{{ trace.contentType }}</code></dd>
        </div>
        <div v-if="trace.text">
          <dt>{{ t("serviceTestLogModelText") }}</dt>
          <dd>{{ trace.text }}</dd>
        </div>
        <div v-if="trace.message">
          <dt>{{ t("serviceTestLogMessage") }}</dt>
          <dd>{{ trace.message }}</dd>
        </div>
        <div v-if="trace.events?.length">
          <dt>{{ t("serviceTestLogEvents") }}</dt>
          <dd><code>{{ trace.events.join(" → ") }}</code></dd>
        </div>
        <div v-if="trace.jsonKeys?.length">
          <dt>{{ t("serviceTestLogJsonKeys") }}</dt>
          <dd><code>{{ trace.jsonKeys.join(", ") }}</code></dd>
        </div>
      </dl>
      <BlDisclosure v-if="trace.detail" class="service-failure-raw" :label="t('serviceTestLogRaw')">
        <p v-if="trace.detailTotal && trace.detailTotal > (trace.detail?.length ?? 0)" class="service-failure-truncated">
          {{ t("serviceTestLogTruncated", { p1: trace.detailTotal }) }}
        </p>
        <pre class="service-failure-response" :aria-label="t('serviceTestLogResponse')">{{ trace.detail }}</pre>
      </BlDisclosure>
    </div>
    <p v-if="copyStatus === 'copied'" class="service-failure-copy-status" role="status" aria-live="polite">
      {{ t("serviceTestLogCopied") }}
    </p>
    <p v-else-if="copyStatus === 'failed'" class="service-failure-copy-status" role="alert">
      {{ t("serviceTestLogCopyFailed") }}
    </p>
  </div>
</template>

<style scoped>
.service-failure-controls {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.service-failure-log {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--bl2-rule);
  border-radius: var(--bl2-ref-radius-sm);
  background-color: var(--bl2-inset);
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
}
.service-failure-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.service-failure-title {
  color: var(--bl2-fg);
  font-size: 12.5px;
  font-weight: 700;
}
.service-failure-copy-status {
  flex: 1 1 100%;
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.service-failure-facts {
  display: grid;
  gap: 2px;
  margin: 6px 0;
}
.service-failure-facts div {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.service-failure-facts dt {
  min-width: 84px;
}
.service-failure-facts dd {
  min-width: 0;
  margin: 0;
  color: var(--bl2-fg);
  overflow-wrap: anywhere;
}
.service-failure-facts code {
  font-family: var(--bl2-font-mono);
}
.service-failure-hint {
  margin: 0;
  color: var(--bl2-fg);
}
.service-failure-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 10px;
  border-radius: var(--bl2-ref-radius-sm);
  border: 1px solid color-mix(in srgb, var(--bl2-status-error-fg) 28%, var(--bl2-rule));
  background-color: var(--bl2-status-error-soft);
}
.service-failure-summary-copy {
  display: grid;
  gap: 4px;
  flex: 1 1 200px;
  min-width: 0;
}
.service-failure-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.service-failure-status-badge {
  padding: 1px 6px;
  border-radius: 4px;
  background-color: color-mix(in srgb, var(--bl2-status-error-fg) 14%, transparent);
  color: var(--bl2-status-error-fg);
  font: 700 11px/1.4 var(--bl2-font-mono);
}
.service-failure-summary-title {
  color: var(--bl2-status-error-fg);
  font-size: 12.5px;
  font-weight: 700;
}
.service-failure-raw {
  margin-top: 6px;
}
.service-failure-raw summary {
  color: var(--bl2-muted);
  font-weight: 500;
}
.service-failure-truncated {
  margin: 6px 0 0;
  color: var(--bl2-muted);
}
.service-failure-response {
  max-height: 240px;
  margin: 6px 0 0;
  padding: 8px;
  border: 1px solid var(--bl2-rule);
  border-radius: var(--bl2-ref-radius-sm);
  background-color: var(--bl2-inset);
  color: var(--bl2-fg);
  font: 12px/1.45 var(--bl2-font-mono);
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
