<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { DiagnosticCluster, DiagnosticsFilter } from "../../../../extension/src/diagnosticsTypes";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { refreshKeepingPosition, type ScrollPort } from "../groups/dataView";
import DiagnosticsList from "./DiagnosticsList.vue";
import DiagnosticsCaptureRow from "./DiagnosticsCaptureRow.vue";
import { canLoadMore, scopeSummary } from "./paging";
import type { DiagnosticRecord } from "./reasons";
import { classificationLabelKey, classificationTone } from "./triage";
import { formatRecordTime, formatSiteName } from "./detailView";
import type { DiagnosticsController } from "./useDiagnostics";

const props = defineProps<{
  diagnostics: DiagnosticsController;
  historyVisible: boolean;
  drawer?: boolean;
  movieProblems?: DiagnosticRecord[];
  movieProblemsState?: "loading" | "ready" | "error";
}>();
const emit = defineEmits<{
  "update:historyVisible": [value: boolean, trigger?: HTMLElement];
  open: [id: string];
  navigate: [group: "ai"];
}>();
const { t, i18next } = useTranslation();
const d = props.diagnostics;

const feedbackNoticeEl = ref<HTMLElement | null>(null);
const clearAnnouncement = ref("");
const confirming = ref(false);
const clearing = ref(false);
const clearTrigger = shallowRef<HTMLElement>();
const confirmingRawExport = ref(false);
const rawExportTrigger = shallowRef<HTMLElement>();
const shareableScope = { filter: "all", search: "" } as const;
const scroll: ScrollPort = { read: () => globalThis.scrollY ?? 0, write: (top) => globalThis.scrollTo?.({ top }) };

const noticeText = computed(() => {
  const notice = d.notice.value;
  return notice ? t(notice.key, { p1: notice.detail ?? "" }) : "";
});
const counts = computed(() => d.list.value.counts);
const records = computed(() => d.list.value.summaries as DiagnosticRecord[]);
const clusters = computed(() => d.list.value.clusters ?? []);
const scope = computed(() => scopeSummary(d.list.value, d.filter.value, d.submittedSearch.value));
const hasHistory = computed(() => (counts.value.all ?? 0) > 0);
const filters = computed(() => [
  { value: "all", label: `${t("diagnosticsAll")} ${counts.value.all ?? "–"}` },
  { value: "normal", label: `${t("diagnosticsNormal")} ${counts.value.normal ?? "–"}` },
  { value: "abnormal", label: `${t("diagnosticsAbnormal")} ${counts.value.abnormal ?? "–"}` },
]);
const matchText = computed(() => scope.value.total === null ? "" : [
  t("diagnosticsMatchingCount", { p1: String(scope.value.total) }),
  t("diagnosticsLoadedCount", { p1: String(scope.value.loaded) }),
  d.submittedSearch.value ? `“${d.submittedSearch.value}”` : "",
].filter(Boolean).join(" · "));
const queryFailed = computed(() => d.notice.value?.key === "diagnosticsQueryFailed");
const emptyText = computed(() => t(counts.value.all === 0 ? "diagnosticsNoHistory" : "diagnosticsEmpty"));
const clearableEmptyScope = computed(() => !d.loading.value && !queryFailed.value && records.value.length === 0
  && scope.value.total === 0 && (Boolean(d.submittedSearch.value) || d.filter.value !== "all"));
const refreshBusy = computed(() => d.loadingKind.value === "refresh");
const feedbackNotice = computed(() => d.notice.value?.key.startsWith("diagnosticsExport") ? noticeText.value : "");
const localNotice = computed(() => {
  if (d.storageError.value) return t("diagnosticsStorageError", { p1: d.storageError.value });
  if (!d.preferenceKnown.value) return t("diagnosticsPreferenceUnknown");
  return (d.notice.value?.key === "diagnosticsPreferenceSaveFailed"
    || d.notice.value?.key === "diagnosticsClearFailed") ? noticeText.value : "";
});
watch(feedbackNotice, async (value) => {
  if (!value) return;
  await nextTick();
  const node = feedbackNoticeEl.value;
  const reduceMotion = node?.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  node?.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest" });
});

function clusterReasonLabel(cluster: DiagnosticCluster): string {
  if (cluster.reason === "request") return t("diagnosticsBadgeRequest");
  if (cluster.reason === "format") return t("diagnosticsBadgeFormat");
  if (cluster.reason === "untranslated") return t("diagnosticsBadgeUntranslated");
  return cluster.reason ? t(`diagnosticsClusterReason_${cluster.reason}`, { defaultValue: cluster.reason }) : t("diagnosticsAbnormal");
}
function clusterClassLabel(cluster: DiagnosticCluster): string {
  const label = classificationLabelKey(cluster.classification);
  return label ? t(label[0], { defaultValue: label[1] }) : "";
}
function clusterTone(cluster: DiagnosticCluster): "error" | "warning" | "neutral" {
  return classificationTone(cluster.classification);
}
function clusterLatestText(cluster: DiagnosticCluster): string {
  const latest = [cluster.latestAt === null ? "" : formatRecordTime(cluster.latestAt, i18next.language, true),
    formatSiteName(cluster.latestSiteId), cluster.latestProviderName].filter(Boolean).join(" · ");
  return latest ? t("diagnosticsRecentOccurrence", { p1: latest }) : "";
}
function openAdvanced(event: MouseEvent, cluster?: DiagnosticCluster): void {
  d.filter.value = cluster ? "abnormal" : "all";
  d.draftSearch.value = cluster?.queryTerm ?? "";
  if (d.submittedSearch.value !== d.draftSearch.value) d.submitSearch();
  emit("update:historyVisible", true, event.currentTarget as HTMLElement);
}
function openCluster(event: MouseEvent, cluster: DiagnosticCluster): void {
  if (cluster.classification === "user_action" && cluster.latestRecordId !== undefined && d.list.value.generation !== null) {
    emit("open", String(cluster.latestRecordId));
  } else {
    openAdvanced(event, cluster);
  }
}
function setFilter(value: string): void {
  d.filter.value = value as DiagnosticsFilter;
}
function setDraft(value: string): void {
  d.draftSearch.value = value;
}
async function clearSearchAndFilters(): Promise<void> {
  d.draftSearch.value = "";
  d.filter.value = "all";
  clearAnnouncement.value = "";
  d.submitSearch();
  await nextTick();
  clearAnnouncement.value = t("diagnosticsNoResultsClear");
}
function requestRawExport(event: MouseEvent): void {
  rawExportTrigger.value = event.currentTarget as HTMLElement;
  confirmingRawExport.value = true;
}
async function confirmRawExport(): Promise<void> {
  confirmingRawExport.value = false;
  if (d.enabled.value) await d.exportScope(undefined, "raw");
}
function requestClear(event: MouseEvent): void {
  clearTrigger.value = event.currentTarget as HTMLElement;
  if (d.notice.value?.key === "diagnosticsClearFailed") d.notice.value = null;
  confirming.value = true;
}
async function confirmClear(): Promise<void> {
  if (clearing.value) return;
  clearing.value = true;
  try {
    await d.clearAll();
    if (d.notice.value?.key !== "diagnosticsClearFailed") confirming.value = false;
  } finally {
    clearing.value = false;
  }
}
</script>

<template>
  <div class="diagnostics-panel">
    <template v-if="!historyVisible">
      <section class="data-section" aria-labelledby="diagnostics-problems-heading">
        <div class="data-row-head">
          <h2 id="diagnostics-problems-heading" class="data-label">
            {{ t(drawer ? "diagnosticsMovieRecentStatus" : "diagnosticsProblemsHeading") }}
          </h2>
          <BlButton v-if="!drawer && clusters.length" variant="text" size="sm" data-open-history @click="openAdvanced($event)">
            {{ t("diagnosticsAllRecords") }} ›
          </BlButton>
        </div>
        <template v-if="drawer">
          <BlNotice v-if="movieProblemsState === 'error'" state="error" :message="t('diagnosticsQueryFailed')" />
          <DiagnosticsList v-else-if="movieProblems?.length" :records="movieProblems" @select="emit('open', $event)" />
          <p v-else-if="movieProblemsState === 'loading'" class="data-hint" aria-busy="true">{{ t("diagnosticsLoading") }}</p>
          <p v-else class="diagnostics-quiet" role="status">
            <span class="diagnostics-quiet-dot" aria-hidden="true" />{{ t("diagnosticsNoMovieProblems") }}
          </p>
        </template>
        <template v-else>
          <BlNotice v-if="queryFailed" state="error" :message="t('diagnosticsQueryFailed')">
            <template #action>
              <BlButton variant="text" size="sm" @click="d.refreshNow()">{{ t("diagnosticsReread") }}</BlButton>
            </template>
          </BlNotice>
          <p v-else-if="d.list.value.version < 0" class="data-hint" aria-busy="true">{{ t("diagnosticsLoading") }}</p>
          <ol v-else-if="clusters.length" class="problem-list bl2-well" :aria-label="t('diagnosticsProblemsHeading')">
            <li v-for="cluster in clusters" :key="cluster.key">
              <button type="button" class="problem-row" :data-diagnostic-id="cluster.latestRecordId"
                @click="openCluster($event, cluster)">
                <span class="bl2-dot" :data-tone="clusterTone(cluster) === 'error' ? 'error' : 'warning'" aria-hidden="true" />
                <span class="problem-copy">
                  <span class="problem-heading">
                    <strong>{{ clusterReasonLabel(cluster) }}</strong>
                    <BlTag v-if="clusterClassLabel(cluster)" :variant="clusterTone(cluster)">{{ clusterClassLabel(cluster) }}</BlTag>
                  </span>
                  <span v-if="clusterLatestText(cluster)" class="problem-latest">{{ clusterLatestText(cluster) }}</span>
                </span>
                <BlTag class="problem-count" :variant="clusterTone(cluster)">
                  {{ t(cluster.count === 1 ? 'diagnosticsOccurrencesOne' : 'diagnosticsOccurrences', { p1: String(cluster.count) }) }}
                </BlTag>
              </button>
            </li>
          </ol>
          <p v-else class="diagnostics-quiet" role="status">
            <span class="bl2-dot" data-tone="success" aria-hidden="true" />{{ t("diagnosticsNoRecentProblems") }}
          </p>
        </template>
      </section>

      <section class="data-section" aria-labelledby="diagnostics-feedback-heading">
        <h2 id="diagnostics-feedback-heading" class="data-label">{{ t("diagnosticsTroubleshooting") }}</h2>
        <BlCard class="data-card diagnostics-card">
          <div v-if="!drawer" class="diagnostics-setting-row">
            <div class="data-copy">
              <p class="data-title">{{ t("diagnosticsShareableReport") }}</p>
              <p class="data-hint">{{ t("diagnosticsExportNote") }}</p>
            </div>
            <BlButton size="sm" variant="secondary" :disabled="d.exporting.value || !hasHistory" @click="d.exportScope(shareableScope, 'shareable')">
              {{ t(d.exporting.value ? "diagnosticsExportProgress" : "diagnosticsExport") }}
            </BlButton>
          </div>
          <div class="diagnostics-setting-row">
            <div class="data-copy">
              <p class="data-title">{{ t(drawer ? "diagnosticsMovieHelpTitle" : "diagnosticsAdvancedRowTitle") }}</p>
              <p class="data-hint">{{ t(drawer ? "diagnosticsMovieHelp" : "diagnosticsAdvancedRowHint") }}</p>
            </div>
            <BlButton size="sm" variant="secondary" data-history-toggle @click="openAdvanced($event)">
              {{ t(drawer ? "diagnosticsAdvancedTitle" : "diagnosticsOpenAdvanced") }} ›
            </BlButton>
          </div>
          <div v-if="feedbackNotice" ref="feedbackNoticeEl" class="data-card-notices">
            <BlNotice :state="d.notice.value?.kind === 'info' ? 'success' : 'error'" :message="feedbackNotice" />
          </div>
        </BlCard>
        <p v-if="!drawer" class="diagnostics-callout">
          {{ t("diagnosticsAiDataMoved") }}
          <BlButton size="sm" variant="text" @click="emit('navigate', 'ai')">{{ t("groupAiTitle") }}</BlButton>{{ t("diagnosticsAiDataMovedSuffix") }}
        </p>
      </section>
    </template>

    <template v-else>
      <div class="detail-nav">
        <BlButton variant="text" size="sm" @click="emit('update:historyVisible', false)">← {{ t("diagnosticsBackToList") }}</BlButton>
        <span class="detail-crumb">{{ t("groupDataTitle") }} › {{ t("diagnosticsAdvancedTitle") }}</span>
      </div>
      <header class="group-head">
        <h1 id="diagnostics-advanced-title" class="group-title" data-advanced-heading tabindex="-1">{{ t("diagnosticsAdvancedTitle") }}</h1>
        <p class="group-lead">{{ t("diagnosticsAdvancedLead") }}</p>
      </header>

      <section class="data-section diagnostics-history" aria-labelledby="diagnostics-history-heading">
        <div class="data-row-head">
          <h2 id="diagnostics-history-heading" class="data-label">
            {{ counts.all === null ? t("diagnosticsRequestHistoryHeading") : t("diagnosticsRequestHistoryCount", { p1: String(counts.all) }) }}
          </h2>
          <BlSegmented class="diagnostics-filters" :aria-label="t('diagnosticsFilters')" :model-value="d.filter.value"
            :options="filters" @update:model-value="setFilter" />
        </div>
        <div class="bl2-well history-well">
          <BlNotice v-if="queryFailed" state="error" :message="t('diagnosticsQueryFailed')">
            <template #action>
              <BlButton variant="text" size="sm" @click="d.refreshNow()">{{ t("diagnosticsReread") }}</BlButton>
            </template>
          </BlNotice>
          <DiagnosticsList v-if="records.length" :records="records" embedded @select="emit('open', $event)" />
          <p v-else-if="d.loading.value" class="empty-records" aria-busy="true">{{ t("diagnosticsReading") }}</p>
          <p v-else-if="!queryFailed" class="empty-records" role="status">{{ emptyText }}</p>
        </div>
        <details class="diagnostics-search-more" :open="d.submittedSearch.value ? true : undefined">
          <summary data-diagnostic-search-toggle>{{ t("diagnosticsSearchRecords") }}<span v-if="matchText && d.submittedSearch.value"> · {{ matchText }}</span></summary>
          <form class="diagnostic-search" role="search" @submit.prevent="d.submitSearch()">
            <BlInput class="diagnostic-search-input" :model-value="d.draftSearch.value" :aria-label="t('diagnosticsSearch')"
              :title="t('diagnosticsSearchHint')" :placeholder="t('diagnosticsSearchPlaceholder')" data-diagnostic-search
              @update:model-value="setDraft" />
            <div class="diagnostic-search-actions">
              <BlButton variant="secondary" size="sm" type="submit" :disabled="refreshBusy">{{ t("diagnosticsSearchAction") }}</BlButton>
              <BlButton variant="secondary" size="sm" :disabled="refreshBusy" @click="refreshKeepingPosition(d, scroll)">
                {{ t(refreshBusy ? "diagnosticsRefreshing" : "diagnosticsRefresh") }}
              </BlButton>
            </div>
          </form>
          <p v-if="matchText" class="data-hint">{{ matchText }}</p>
        </details>
        <div v-if="d.hasUpdates.value" class="data-row-head">
          <p role="status" class="data-hint">{{ t("diagnosticsUpdatesAvailable") }}</p>
          <BlButton variant="text" size="sm" :disabled="refreshBusy" @click="refreshKeepingPosition(d, scroll)">{{ t("diagnosticsRefresh") }}</BlButton>
        </div>
        <BlButton v-if="clearableEmptyScope" variant="text" size="sm" @click="clearSearchAndFilters">{{ t("diagnosticsNoResultsClear") }}</BlButton>
        <p v-if="clearAnnouncement" class="data-hint" role="status" aria-live="polite">{{ clearAnnouncement }}</p>
        <BlButton v-if="canLoadMore(d.list.value)" class="load-more" variant="secondary" size="sm"
          :disabled="d.loadingKind.value === 'loadMore'" @click="d.loadMore()">{{ t("diagnosticsLoadMore") }}</BlButton>
      </section>

      <section class="data-section" aria-labelledby="diagnostics-local-heading">
        <h2 id="diagnostics-local-heading" class="data-label">{{ t("diagnosticsDeveloperMode") }}</h2>
        <BlCard class="data-card diagnostics-card">
          <DiagnosticsCaptureRow :enabled="d.enabled.value" :known="d.preferenceKnown.value" @update:model-value="d.setCapture($event)" />
          <div v-if="d.enabled.value" class="diagnostics-setting-row">
            <div class="data-copy">
              <p class="data-title">{{ t("diagnosticsExportRaw") }}</p>
              <p class="data-hint">{{ t("diagnosticsExportRawHint") }}</p>
              <p v-if="d.submittedSearch.value || d.filter.value !== 'all'" class="data-hint">{{ matchText }}</p>
            </div>
            <BlButton variant="secondary" size="sm" :disabled="d.exporting.value || d.loading.value || !scope.total" @click="requestRawExport">
              {{ t(d.exporting.value ? "diagnosticsExportProgress" : "diagnosticsExportRawFile") }}
            </BlButton>
          </div>
          <div class="diagnostics-setting-row">
            <div class="data-copy">
              <p class="data-title">{{ t("diagnosticsClearLocal") }}</p>
              <p class="data-hint">{{ t("diagnosticsClearConfirmScope") }}</p>
            </div>
            <BlButton variant="danger-text" size="sm" :disabled="!hasHistory || clearing" @click="requestClear">
              {{ t("diagnosticsClearAllRecords") }}
            </BlButton>
          </div>
          <div v-if="localNotice && !confirming" class="data-card-notices">
            <BlNotice state="error" :message="localNotice" />
          </div>
          <div v-if="feedbackNotice" ref="feedbackNoticeEl" class="data-card-notices">
            <BlNotice :state="d.notice.value?.kind === 'info' ? 'success' : 'error'" :message="feedbackNotice" />
          </div>
        </BlCard>
      </section>
    </template>

    <BlConfirmDialog v-model:open="confirmingRawExport" :title="t('diagnosticsExportRawTitle')"
      :description="t('diagnosticsExportRawConfirm')" :confirm-label="t('diagnosticsExportRawAction')"
      :cancel-label="t('commonCancel')" :trigger="rawExportTrigger" @confirm="confirmRawExport" />
    <BlConfirmDialog v-model:open="confirming" :title="t('diagnosticsClearTitle')"
      :description="t('diagnosticsClearConfirmScope')" :confirm-label="t('commonClearAll')" :cancel-label="t('commonCancel')"
      :busy-label="t('commonClearing')" :busy="clearing" :error="d.notice.value?.key === 'diagnosticsClearFailed' ? noticeText : undefined"
      :trigger="clearTrigger" @confirm="confirmClear" />
  </div>
</template>

<style scoped>
.diagnostics-panel { display: grid; gap: var(--settings-status-gap, 22px); min-width: 0; }
.diagnostics-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
}
.diagnostics-setting-row + .diagnostics-setting-row,
:deep(.bl2-setting-row) + .diagnostics-setting-row { border-top: 1px solid var(--bl2-rule); }
.diagnostics-setting-row > .data-copy { flex: 1; }
.diagnostics-setting-row > :deep([data-bl2-part="button"]) { flex-shrink: 0; }
.diagnostics-card :deep(.bl2-card-body) { gap: 0; padding: 0; }
.diagnostics-setting-row .data-title { font-size: 14px; font-weight: 700; line-height: 1.5; }
.diagnostics-setting-row .data-hint { font-size: 12.5px; font-weight: 400; line-height: 1.45; }
.diagnostics-quiet {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 16px;
  border: 1px solid var(--bl2-rule);
  border-radius: 12px;
  background: var(--bl2-surface);
  color: var(--bl2-fg-2);
  font-size: 13px;
}
.diagnostics-quiet-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--bl2-subtle); flex: none; }
.diagnostics-callout {
  padding: 9px 12px;
  border: 1px dashed var(--bl2-rule-2);
  border-radius: 9px;
  background: rgb(127 148 174 / 5%);
  color: var(--bl2-muted);
  font-size: 12px;
}
.diagnostics-callout :deep([data-bl2-part="button"]) { vertical-align: baseline; }
.diagnostics-search-more { color: var(--bl2-muted); font-size: 12px; }
.diagnostics-search-more > summary { width: fit-content; max-width: 100%; cursor: pointer; overflow-wrap: anywhere; }
.diagnostics-search-more[open] > summary { margin-bottom: 8px; }
.diagnostics-search-more .diagnostic-search { justify-content: flex-start; }
.diagnostics-search-more .data-hint { margin-top: 8px; font-size: 12px; }
@container (max-width: 520px) {
  .diagnostics-setting-row { padding: 12px 14px; }
}
@container (max-width: 320px) {
  .diagnostics-setting-row { flex-wrap: wrap; }
  .diagnostics-setting-row > .data-copy { flex-basis: 100%; }
}
</style>