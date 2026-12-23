<script setup lang="ts">
import { useTranslation } from "i18next-vue";
import BlTag from "@/components/soft/BlTag.vue";
import { formatRecordTime, formatSiteName, providerText, recordAccessibleName, taskText } from "./detailView";
import { describeFailureCounts, failureInfo, recordStatus, type DiagnosticRecord } from "./reasons";
import { glossaryMismatchCount } from "./glossaryDiagnostics";

withDefaults(defineProps<{ records: DiagnosticRecord[]; embedded?: boolean }>(), { embedded: false });
const emit = defineEmits<{ select: [id: string] }>();
const { t, i18next } = useTranslation();

function resultLabel(record: DiagnosticRecord): string {
  const failure = failureInfo(record);
  if (failure) {
    const reason = failure.reason
      ? t(`diagnosticsClusterReason_${failure.reason}`, { defaultValue: t(failure.messageKey) })
      : t("diagnosticsAbnormal");
    const counts = describeFailureCounts(failure.counts, t);
    const label = counts ? `${reason} ${counts}` : reason;
    return typeof record.httpStatus === "number" ? `${label} (${record.httpStatus})` : label;
  }
  if (recordStatus(record) === "pending") return t("diagnosticsPending");
  return typeof record.acceptedCount === "number"
    ? t(record.acceptedCount === 1 ? "diagnosticsCompletedCountOne" : "diagnosticsCompletedCount", { p1: String(record.acceptedCount) })
    : t("diagnosticsCompleted");
}
function requestMetadata(record: DiagnosticRecord): string {
  const elapsed = typeof record.durationMs === "number" ? record.durationMs
    : typeof record.completedAt === "number" && typeof record.at === "number" ? record.completedAt - record.at : null;
  const duration = elapsed === null || !Number.isFinite(elapsed) || elapsed < 0 ? ""
    : elapsed >= 1000 ? `${Number((elapsed / 1000).toFixed(1))} s` : `${Math.round(elapsed)} ms`;
  const service = [providerText(record), record.model].filter(Boolean).join(" / ");
  return [formatRecordTime(record.at, i18next.language, true), formatSiteName(record.siteId), service, duration].filter(Boolean).join(" · ");
}
function rowDotTone(record: DiagnosticRecord): "success" | "warning" | "error" {
  const status = recordStatus(record);
  if (status === "normal") return "success";
  if (status === "pending") return "warning";
  return "error";
}
</script>

<template>
  <div :class="embedded ? 'record-list' : 'record-list bl2-well'">
    <button
      v-for="record in records"
      :key="record.id"
      type="button"
      :data-diagnostic-id="String(record.id)"
      class="record-row"
      :aria-label="[recordAccessibleName(record, t), glossaryMismatchCount(record) ? t('glossaryMismatch', { p1: glossaryMismatchCount(record) }) : ''].filter(Boolean).join(' · ')"
      @click="emit('select', String(record.id))"
    >
      <span class="bl2-dot" :data-tone="rowDotTone(record)" aria-hidden="true" />
      <span class="record-main">
        <strong class="record-head-line">#{{ record.id }} {{ [taskText(record, t), resultLabel(record)].filter(Boolean).join(" · ") }}</strong>
        <span class="record-context">{{ requestMetadata(record) }}</span>
        <span v-if="glossaryMismatchCount(record)" class="record-context">
          {{ t("glossaryMismatch", { p1: glossaryMismatchCount(record) }) }}
        </span>
      </span>
      <BlTag :variant="rowDotTone(record)">
        {{ t(recordStatus(record) === 'normal' ? 'diagnosticsNormal' : recordStatus(record) === 'pending' ? 'diagnosticsPending' : 'diagnosticsAbnormal') }}
      </BlTag>
    </button>
  </div>
</template>
