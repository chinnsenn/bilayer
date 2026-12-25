<script setup lang="ts">
import { computed, ref, shallowRef, type ComponentPublicInstance } from "vue";
import { ChevronRight } from "@lucide/vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import { aggregateDailyUsage, formatTokenValue, formatUsageCount } from "./dailyUsageView";
import { useDailyUsage } from "./useDailyUsage";

const { t, i18next } = useTranslation();
const { rows, loading, readFailed, clearing, refresh, clearAll } = useDailyUsage();
const servicesOpen = ref(false);
const confirming = ref(false);
const clearFailed = ref(false);
const cleared = ref(false);
const headerAction = ref<ComponentPublicInstance>();
const clearTrigger = shallowRef<HTMLElement>();
const summary = computed(() => aggregateDailyUsage(rows.value));
const totals = computed(() => summary.value.totals);
const groups = computed(() => summary.value.groups);
const hasUsage = computed(() => groups.value.length > 0);
const tokenValue = (value: number, reports: number, calls: number) =>
  formatTokenValue(value, reports, calls, i18next.language);
const numberText = (value: number) => formatUsageCount(value, i18next.language);
const cacheReuseLabel = computed(() => {
  const { cacheHits, translatedCues } = totals.value;
  const subtitles = cacheHits + translatedCues;
  if (!subtitles) return t("diagnosticsUsageCacheHits");
  const locale = i18next.language.replace("_", "-");
  const share = new Intl.NumberFormat(locale, { style: "percent" }).format(cacheHits / subtitles);
  return t("aiUsageCacheShare", { p1: share, defaultValue: "Cache reuse ({{p1}} of subtitles)" });
});
const coverageText = computed(() => t("diagnosticsUsageReportedCalls", {
  count: totals.value.upstreamCalls,
  p1: numberText(totals.value.upstreamCalls),
  p2: numberText(totals.value.reportedCalls),
}));

function activateHeaderAction(): void {
  if (hasUsage.value) servicesOpen.value = !servicesOpen.value;
  else void refresh();
}
function requestClear(event: MouseEvent): void {
  clearTrigger.value = event.currentTarget as HTMLElement;
  cleared.value = false;
  clearFailed.value = false;
  confirming.value = true;
}
async function confirmClear(): Promise<void> {
  clearFailed.value = false;
  if (await clearAll()) {
    servicesOpen.value = false;
    cleared.value = true;
    confirming.value = false;
  } else {
    clearFailed.value = true;
  }
}
</script>

<template>
  <section class="activity-section" aria-labelledby="daily-usage-heading">
    <div class="activity-heading">
      <h2 id="daily-usage-heading" class="data-label">{{ t('aiUsageWindow', { defaultValue: 'AI activity in the last 7 days' }) }}</h2>
      <BlButton
        ref="headerAction"
        variant="text"
        size="sm"
        :aria-expanded="hasUsage ? servicesOpen : undefined"
        :aria-controls="hasUsage ? 'daily-usage-services' : undefined"
        :aria-busy="!hasUsage && loading || undefined"
        @click="activateHeaderAction"
      >
        {{ hasUsage
          ? servicesOpen
            ? t('aiUsageHideDetails', { defaultValue: 'Hide details' })
            : t('aiUsageShowDetails', { defaultValue: 'View by service' })
          : t('diagnosticsUsageRefresh') }}
        <ChevronRight v-if="hasUsage && !servicesOpen" :size="14" aria-hidden="true" />
      </BlButton>
    </div>
    <BlCard class="activity-card" :aria-busy="loading || undefined">
      <dl v-if="hasUsage" class="activity-metrics">
        <div class="activity-metric">
          <dt>{{ t('diagnosticsUsageCalls') }}</dt>
          <dd>{{ numberText(totals.upstreamCalls) }}</dd>
        </div>
        <div class="activity-metric">
          <dt>{{ t('diagnosticsUsageNewCues') }}</dt>
          <dd>{{ numberText(totals.translatedCues) }}</dd>
        </div>
        <div class="activity-metric">
          <dt>{{ cacheReuseLabel }}</dt>
          <dd>{{ numberText(totals.cacheHits) }}</dd>
        </div>
      </dl>
      <p v-if="readFailed" class="activity-note activity-error" role="status">{{ t('diagnosticsUsageError') }}</p>
      <p v-if="cleared" class="activity-note" role="status">{{ t('aiUsageCleared', { defaultValue: 'AI usage cleared.' }) }}</p>
      <p v-else-if="!hasUsage && !readFailed" class="activity-note" role="status">
        {{ loading ? t('diagnosticsUsageLoading') : t('diagnosticsUsageEmpty') }}
      </p>
      <div v-if="hasUsage" v-show="servicesOpen" id="daily-usage-services" :aria-label="t('diagnosticsUsageByService')" role="region">
        <ul v-if="servicesOpen" class="activity-services">
          <li v-for="group in groups" :key="group.key" class="activity-service">
            <strong>{{ group.providerName || group.providerId }}<template v-if="group.model"> · {{ group.model }}</template></strong>
            <div class="activity-service-counts">
              <span>{{ t('diagnosticsUsageCalls') }} {{ numberText(group.upstreamCalls) }}</span>
              <span>{{ t('diagnosticsUsageNewCues') }} {{ numberText(group.translatedCues) }}</span>
              <span>{{ t('diagnosticsUsageCacheHits') }} {{ numberText(group.cacheHits) }}</span>
            </div>
            <div class="activity-service-counts">
              <span>{{ t('diagnosticsUsageInputTokens') }} {{ tokenValue(group.inputTokens, group.inputReportedCalls, group.upstreamCalls) }}</span>
              <span>{{ t('diagnosticsUsageOutputTokens') }} {{ tokenValue(group.outputTokens, group.outputReportedCalls, group.upstreamCalls) }}</span>
              <span>{{ t('diagnosticsUsageTotalTokens') }} {{ tokenValue(group.totalTokens, group.totalReportedCalls, group.upstreamCalls) }}</span>
            </div>
          </li>
        </ul>
        <div v-if="servicesOpen" class="activity-footer">
          <p>{{ coverageText }} {{ t('diagnosticsUsageCostNote') }}</p>
          <div class="activity-actions">
            <BlButton variant="secondary" size="sm" :disabled="loading || clearing" @click="refresh">{{ t('diagnosticsUsageRefresh') }}</BlButton>
            <BlButton variant="danger-text" size="sm" :disabled="clearing" @click="requestClear">{{ t('aiUsageClear', { defaultValue: 'Clear usage' }) }}</BlButton>
          </div>
        </div>
      </div>
    </BlCard>
    <BlConfirmDialog
      v-model:open="confirming"
      :title="t('aiUsageClearTitle', { defaultValue: 'Clear recent AI activity?' })"
      :description="t('aiUsageClearDescription', { defaultValue: 'This clears the local usage counters for all services. Your translation cache and request diagnostics are kept.' })"
      :confirm-label="t('aiUsageClear', { defaultValue: 'Clear usage' })"
      :cancel-label="t('commonCancel')"
      :busy-label="t('commonClearing')"
      :busy="clearing"
      :error="clearFailed ? t('aiUsageClearFailed', { defaultValue: 'Could not clear AI usage. Try again.' }) : undefined"
      :trigger="clearTrigger"
      :fallback-focus="headerAction?.$el"
      @confirm="confirmClear"
    />
  </section>
</template>

<style scoped>
.activity-section {
  container-type: inline-size;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.activity-heading,
.activity-footer,
.activity-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.activity-card :deep(.bl2-card-body) {
  gap: 0;
  padding: 0;
}
.activity-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 0;
}
.activity-metric {
  display: grid;
  gap: 3px;
  padding: 12px 18px;
  overflow-wrap: anywhere;
}
.activity-metric + .activity-metric {
  border-inline-start: 1px solid var(--bl2-rule);
}
.activity-metric dt {
  color: var(--bl2-muted);
  font-size: 11.5px;
  line-height: 1.4;
}
.activity-metric dd {
  margin: 0;
  color: var(--bl2-fg);
  font: 700 15px / 1.35 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}
.activity-services {
  margin: 0;
  padding: 0;
  list-style: none;
}
.activity-service,
.activity-footer,
.activity-metrics + .activity-note {
  border-top: 1px solid var(--bl2-rule);
}
.activity-service {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}
.activity-service strong {
  color: var(--bl2-fg);
  font-size: 14px;
}
.activity-service-counts {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
  font-variant-numeric: tabular-nums;
}
.activity-note,
.activity-service,
.activity-footer {
  padding: 12px 18px;
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
}
.activity-error {
  color: var(--bl2-status-error-fg);
}
.activity-footer p {
  flex: 1 1 220px;
  min-width: 0;
}
@container (max-width: 520px) {
  .activity-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .activity-metric:last-child {
    grid-column: 1 / -1;
    border-top: 1px solid var(--bl2-rule);
    border-inline-start: 0;
  }
  .activity-metric,
  .activity-note,
  .activity-service,
  .activity-footer {
    padding: 10px 14px;
  }
}
</style>
