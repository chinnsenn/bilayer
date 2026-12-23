<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlTag from "@/components/soft/BlTag.vue";
import FailureLog from "../FailureLog.vue";
import JsonTree from "./JsonTree.vue";
import {
  attemptRows, copyCurrent, formatRecordTime, knownContext, orderedRows, providerCallRows, providerText, recordFailureTrace, relatedAttemptLabel, sourceContext, subtitleRows, taskText,
  type ProviderCallRow,
} from "./detailView";
import { recordPayloadText, resolvePayload } from "./payload";
import { describeFailure, recordBadge, recordBadgeLabel, type DiagnosticRecord } from "./reasons";
import RubyText from "./RubyText.vue";
import { buildSubtitleCards, type SubtitleRecord } from "./subtitlePreview";
import { classificationLabelKey, classificationTone, remediationAction, stageTimeline } from "./triage";
import { glossaryMismatchCount, glossaryMismatchCueIds, glossaryMismatchDetails, glossaryDiagnosticTarget } from "./glossaryDiagnostics";
import { getSettingsSource, getTabState, openGlossaryDrawer, type PageState, type SettingsSource } from "../../lib/runtime";

type Area = "request" | "response" | "info";
type Format = "raw" | "json" | "tree";
interface DetailFields {
  request?: { body?: string } | null;
  response?: { body?: string; block?: unknown } | null;
  state?: string;
  [field: string]: unknown;
}

const props = withDefaults(defineProps<{
  record: DiagnosticRecord;
  relatedAttempts?: DiagnosticRecord[];
  highlightCueId?: string | null;
  captureEnabled?: boolean;
  captureKnown?: boolean;
  captureError?: boolean;
  fromHistory?: boolean;
}>(), {
  relatedAttempts: () => [],
  highlightCueId: null,
  captureKnown: true,
});
const emit = defineEmits<{ back: []; navigate: [group: "ai" | "subtitles"]; openRelated: [id: string]; enableCapture: [] }>();
const { t, i18next } = useTranslation();
function glossaryMismatchText(source: string, target: string): string {
  return t("glossaryMismatchDetail", { defaultValue: "原文出现 {{p1}}，约定译名 {{p2}}，译文没有使用。", p1: source, p2: target });
}

const rawExpanded = ref(false);
const area = ref<Area>("request");
const format = ref<Format>("raw");
const copyNotice = ref<"copied" | "failed" | null>(null);
const invalidFormat = ref(false);
const glossarySource = ref<SettingsSource | null>(null);
const glossaryPlayback = ref<PageState | null>(null);
const glossaryOpening = ref<string | null>(null);
const glossaryOpenError = ref(false);

watch(area, resetPayload);
watch(() => props.captureEnabled && props.captureKnown, (enabled) => {
  if (!enabled) rawExpanded.value = false;
});

const AREAS: Array<{ id: Area; key: string; fallback: string }> = [
  { id: "request", key: "diagnosticsRequest", fallback: "请求" },
  { id: "response", key: "diagnosticsResponse", fallback: "响应" },
  { id: "info", key: "diagnosticsInfo", fallback: "信息" },
];
const FORMATS: Array<{ id: Format; key: string; fallback: string }> = [
  { id: "raw", key: "diagRaw", fallback: "原文" },
  { id: "json", key: "diagFormatted", fallback: "JSON" },
  { id: "tree", key: "diagnosticsTree", fallback: "树状" },
];
const areaOptions = computed(() => AREAS.map((item) => ({
  value: item.id, label: t(item.key, { defaultValue: item.fallback }),
})));
const formatOptions = computed(() => FORMATS.map((item) => ({
  value: item.id, label: t(item.key, { defaultValue: item.fallback }),
})));
const ROW_STATE_LABELS: Record<string, [string, "warning" | "neutral"]> = {
  missing: ["diagnosticsRowMissing", "warning"],
  unparsed: ["diagnosticsRowUnparsed", "warning"],
  pending: ["diagnosticsRowPending", "neutral"],
};

const rec = computed(() => props.record as DetailFields);
const glossaryCount = computed(() => glossaryMismatchCount(props.record));
const glossaryCueIds = computed(() => glossaryMismatchCueIds(props.record));
const glossaryDetails = computed(() => glossaryMismatchDetails(rec.value, props.captureKnown && props.captureEnabled === true));
watch(() => [props.record, props.captureKnown, props.captureEnabled, glossaryCount.value], async (_value, _previous, onCleanup) => {
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  glossarySource.value = null;
  glossaryPlayback.value = null;
  glossaryOpenError.value = false;
  if (!props.captureKnown || !props.captureEnabled || !glossaryDetails.value.size) return;
  const result = await getSettingsSource();
  const source = result.ok ? result.source : null;
  if (!source || cancelled) return;
  const playback = await getTabState(source.tabId);
  if (!cancelled) { glossarySource.value = source; glossaryPlayback.value = playback; }
}, { immediate: true });
function glossaryTarget(entityId: string) {
  return glossaryDiagnosticTarget(props.record, entityId, glossarySource.value, glossaryPlayback.value);
}
async function openGlossaryEntry(entityId: string): Promise<void> {
  if (glossaryOpening.value || !props.captureKnown || !props.captureEnabled) return;
  glossaryOpening.value = entityId;
  glossaryOpenError.value = false;
  const record = props.record;
  try {
    const result = await getSettingsSource();
    const source = result.ok ? result.source : null;
    const playback = source ? await getTabState(source.tabId) : null;
    if (record !== props.record || !props.captureKnown || !props.captureEnabled) return;
    const target = glossaryDiagnosticTarget(record, entityId, source, playback);
    glossaryOpenError.value = !target || !(await openGlossaryDrawer(target)).ok;
  } finally { glossaryOpening.value = null; }
}
const highlightedGlossaryNotice = computed(() => {
  const id = props.highlightCueId;
  if (!id || !glossaryCount.value) return "";
  const count = glossaryDetails.value.get(id)?.length ?? 0;
  if (count) return t("glossaryMismatch", { p1: count });
  if (!Array.isArray(props.record.glossaryMismatchCueIds)) return "";
  return t(glossaryCueIds.value.has(id) ? "glossaryMismatchCue" : "glossaryMismatchOtherCues");
});
const badge = computed(() => recordBadge(props.record));
const badgeLabel = computed(() => recordBadgeLabel(badge.value, t));
const heroTitle = computed(() => {
  const task = props.record.task === "translation"
    ? t("groupAiTitle", { defaultValue: "AI 翻译" })
    : taskText(rec.value, t);
  const status = badge.value === "accepted" ? t("diagnosticsStageFinish", { defaultValue: "完成" }) : badgeLabel.value;
  return [task, status].filter(Boolean).join(" · ");
});
const heroMetaText = computed(() => {
  const start = typeof rec.value.at === "number" ? rec.value.at : undefined;
  const end = typeof rec.value.completedAt === "number" ? rec.value.completedAt : undefined;
  const rawMs = typeof rec.value.durationMs === "number"
    ? rec.value.durationMs
    : typeof start === "number" && typeof end === "number" ? end - start : null;
  const duration = rawMs === null || !Number.isFinite(rawMs) ? "" : rawMs >= 1_000
    ? `${Number((rawMs / 1_000).toFixed(2))} s`
    : `${Math.max(0, Math.round(rawMs))} ms`;
  const model = typeof rec.value.model === "string" ? rec.value.model : "";
  return [providerName.value === "–" ? "" : providerName.value, model, duration].filter(Boolean).join(" · ");
});
function badgeDotTone(kind: string): "success" | "warning" | "error" {
  if (kind === "accepted") return "success";
  if (kind === "pending") return "warning";
  return "error";
}
const heroDotTone = computed(() => badgeDotTone(badge.value));
function timelineDotTone(state: string): "success" | "warning" | "error" | "neutral" {
  if (state === "done") return "success";
  if (state === "active") return "warning";
  if (state === "failed") return "error";
  return "neutral";
}
const classBadge = computed(() => {
  const entry = classificationLabelKey(props.record.classification);
  if (!entry) return null;
  return { label: t(entry[0], { defaultValue: entry[1] }), tone: classificationTone(props.record.classification) };
});
const reasonText = computed(() => {
  if (badge.value === "pending") return t("diagnosticsResultPending", { defaultValue: "请求尚未完成，结果未知。" });
  return describeFailure(props.record, t, true);
});
const remediation = computed(() => remediationAction(props.record));
const failureTrace = computed(() => {
  const trace = recordFailureTrace(props.record);
  if (!trace || (props.captureKnown && props.captureEnabled)) return trace;
  return typeof trace.status === "number" ? { errorCode: trace.errorCode, status: trace.status } : undefined;
});
const timeline = computed(() => stageTimeline(props.record));
const timeText = computed(() => formatRecordTime(rec.value.at, i18next.language, true));
const providerName = computed(() => providerText(rec.value));
const rows = computed(() => orderedRows(subtitleRows({
  cards: buildSubtitleCards(rec.value as SubtitleRecord),
  task: rec.value.task as string | undefined,
  state: rec.value.state as string | undefined,
}), props.highlightCueId));
const totalCueCount = computed<number | null>(() => {
  if (typeof rec.value.expectedCount === "number" && Number.isSafeInteger(rec.value.expectedCount) && rec.value.expectedCount > 0) {
    return rec.value.expectedCount;
  }
  const block = rec.value.response?.block;
  const counts = block && typeof block === "object" ? (block as Record<string, unknown>).counts : null;
  const expected = counts && typeof counts === "object" ? (counts as Record<string, unknown>).expected : null;
  if (typeof expected === "number" && Number.isSafeInteger(expected) && expected > 0) return expected;
  const range = rec.value.subtitleRange as { firstIndex?: unknown; lastIndex?: unknown } | null | undefined;
  if (range && typeof range.firstIndex === "number" && typeof range.lastIndex === "number" && range.lastIndex >= range.firstIndex) {
    return range.lastIndex - range.firstIndex + 1;
  }
  return null;
});
const rowsCountText = computed(() => {
  const total = totalCueCount.value;
  if (!rows.value.length || total === null || rows.value.length >= total) return "";
  return t("diagnosticsComparisonSampled", {
    defaultValue: "{{p1}} / {{p2}}",
    p1: String(rows.value.length),
    p2: String(total),
  });
});
const hasAnnotationRows = computed(() => rows.value.some((row) => Boolean(row.card.annotation)));
const context = computed(() => knownContext(rec.value));
const source = computed(() => sourceContext(rec.value));
const comparisonTitle = computed(() => t("diagnosticsComparison", { defaultValue: "原文与译文" }));
const sourceHeading = computed(() => t("diagnosticsSourceHeading", { defaultValue: "原文" }));
const targetHeading = computed(() => hasAnnotationRows.value
  ? t("diagnosticsAnnotationResult", { defaultValue: "注音" })
  : t("diagnosticsTranslationHeading", { defaultValue: "译文" }));
const acceptedCountText = computed(() => {
  const { acceptedCount } = props.record;
  return typeof acceptedCount === "number" && Number.isSafeInteger(acceptedCount) && acceptedCount >= 0 && totalCueCount.value !== null
    ? t("diagnosticsDetailAcceptedCount", { defaultValue: "已接收 {{p1}} / {{p2}} 句", p1: String(acceptedCount), p2: String(totalCueCount.value) })
    : "";
});
const summaryContext = computed(() => [
  ...source.value.filter(({ key }) => key === "siteId" || key === "mediaId" || key === "languages").map(({ value }) => value),
  acceptedCountText.value,
].filter(Boolean).join(" · "));
const firstLineText = computed(() => {
  const { firstLineMs } = props.record;
  return typeof firstLineMs === "number" && Number.isFinite(firstLineMs) && firstLineMs >= 0
    ? t("diagnosticsFirstLineChip", { defaultValue: "首行 {{p1}} ms", p1: String(Math.round(firstLineMs)) })
    : "";
});
const attempts = computed(() => attemptRows(
  props.record as Record<string, unknown>,
  (props.relatedAttempts ?? []) as Array<Record<string, unknown>>,
));
const providerCalls = computed(() => providerCallRows(props.record as Record<string, unknown>));
const attemptBadge = (row: Record<string, unknown>) => recordBadge(row as DiagnosticRecord);
const attemptStatus = (row: Record<string, unknown>): string => recordBadgeLabel(attemptBadge(row), t);
const providerCallKindLabel = (kind: string): string => {
  const labels: Record<string, [string, string]> = {
    initial: ["diagnosticsProviderCallInitial", "Initial request"],
    repair: ["diagnosticsProviderCallRepair", "Missing lines repair"],
    stream_fallback: ["diagnosticsProviderCallFallback", "Streaming fallback"],
  };
  const [key, fallback] = labels[kind] ?? ["diagnosticsProviderCallUnknown", "Model API call"];
  return t(key, { defaultValue: fallback });
};
const providerCallOutcomeLabel = (outcome: string): string => {
  const labels: Record<string, [string, string]> = {
    http_success: ["diagnosticsProviderCallSuccess", "Response received"],
    http_error: ["diagnosticsProviderCallHttpError", "HTTP error"],
    cancelled: ["diagnosticsProviderCallCancelled", "Cancelled"],
    transport_error: ["diagnosticsProviderCallTransportError", "Connection error"],
    pending: ["diagnosticsProviderCallPending", "Waiting for response"],
    awaiting_response: ["diagnosticsProviderCallPending", "Waiting for response"],
  };
  const [key, fallback] = labels[outcome] ?? ["diagnosticsProviderCallUnknown", "Result unavailable"];
  return t(key, { defaultValue: fallback });
};
const providerCallUsageLabel = (status: ProviderCallRow["usageStatus"]): string => {
  const labels: Record<ProviderCallRow["usageStatus"], [string, string]> = {
    reported: ["diagnosticsUsageReported", "Usage returned"],
    missing: ["diagnosticsUsageMissing", "Usage not returned"],
    pending: ["diagnosticsUsagePending", "Waiting for usage"],
    unknown: ["diagnosticsUsageUnknown", "Usage unavailable"],
  };
  const [key, fallback] = labels[status];
  return t(key, { defaultValue: fallback });
};
const providerCallNumber = (value: number | null): string => value === null
  ? "–" : value.toLocaleString(i18next.language === "zh_CN" ? "zh-CN" : "en");
const hasRequestPayload = computed(() => Boolean(rec.value.request?.body));
const hasResponsePayload = computed(() => Boolean(rec.value.response?.body)
  || Boolean(rec.value.response?.block && typeof rec.value.response.block === "object"));
const hasPayload = computed(() => hasRequestPayload.value || hasResponsePayload.value);
watch(() => props.record.id, () => {
  rawExpanded.value = false;
  area.value = hasRequestPayload.value || !hasResponsePayload.value ? "request" : "response";
  resetPayload();
}, { immediate: true });
const rawText = computed(() => {
  if (area.value === "info") {
    const { request: _req, response: _res, ...meta } = rec.value;
    return JSON.stringify(meta, null, 2);
  }
  return recordPayloadText(rec.value, area.value);
});
const resolved = computed(() => resolvePayload(rawText.value, format.value));
const emptyText = computed(() => t("diagnosticsNoPayload", { defaultValue: "没有可显示的报文。" }));
const copyFeedback = computed(() => (copyNotice.value === "copied"
  ? t("diagnosticsCopied", { defaultValue: "已复制当前视图。" })
  : copyNotice.value === "failed"
    ? t("diagnosticsCopyFailed", { defaultValue: "无法写入剪贴板。" })
    : ""));
function resetPayload(): void {
  format.value = "raw";
  invalidFormat.value = false;
  copyNotice.value = null;
}
function setArea(value: string): void {
  area.value = value as Area;
}
function setFormat(value: string): void {
  const next = value as Format;
  copyNotice.value = null;
  if (next === "raw") {
    format.value = "raw";
    invalidFormat.value = false;
    return;
  }
  const probe = resolvePayload(rawText.value, next);
  if (probe.failed) {
    format.value = "raw";
    invalidFormat.value = true;
    return;
  }
  format.value = next;
  invalidFormat.value = false;
}
async function copy(): Promise<void> {
  const value = resolved.value.text;
  const ok = await copyCurrent(value, (text) => navigator.clipboard.writeText(text));
  copyNotice.value = ok ? "copied" : "failed";
}
function rowStateLabel(state: string): string {
  const entry = ROW_STATE_LABELS[state];
  return entry ? t(entry[0]) : "";
}
function rowStateVariant(state: string): "warning" | "neutral" {
  const entry = ROW_STATE_LABELS[state];
  return entry && entry[1] === "warning" ? "warning" : "neutral";
}
function showRowStateBadge(row: { state: string; card: { annotation?: unknown; target?: unknown } }): boolean {
  if (row.state === "ok") return false;
  if (row.state === "missing" && !row.card.annotation && !row.card.target) return false;
  return true;
}
function isHighlighted(id: string): boolean {
  return Boolean(props.highlightCueId) && id === props.highlightCueId;
}
</script>

<template>
  <article class="detail-page" aria-labelledby="diagnostic-detail-title">
    <div class="detail-nav">
      <BlButton variant="text" size="sm" data-diagnostic-back @click="emit('back')">
        ← {{ fromHistory
          ? t("diagnosticsBackToAdvanced", { defaultValue: "返回高级诊断" })
          : t("diagnosticsBackToList", { defaultValue: "返回翻译状态" }) }}
      </BlButton>
      <span class="detail-crumb" :title="timeText || undefined">
        {{ t("groupDataTitle", { defaultValue: "翻译状态" }) }}
        <template v-if="fromHistory"> › {{ t("diagnosticsAdvancedTitle", { defaultValue: "高级诊断" }) }}</template>
        › #{{ record.id }}
      </span>
    </div>

    <section class="detail-card bl2-card" aria-labelledby="diagnostic-detail-title">
      <div class="detail-summary-head">
        <div class="detail-summary-main">
          <span class="bl2-dot" :data-tone="heroDotTone" aria-hidden="true" />
          <h2 id="diagnostic-detail-title" class="detail-hero-title" data-diagnostic-detail-heading tabindex="-1">
            {{ heroTitle }}
          </h2>
          <BlTag v-if="classBadge" :variant="classBadge.tone">{{ classBadge.label }}</BlTag>
        </div>
        <BlTag v-if="heroMetaText" variant="mono" class="detail-summary-tag">{{ heroMetaText }}</BlTag>
      </div>

      <div v-if="summaryContext || firstLineText || glossaryCount" class="detail-summary-band">
        <span v-if="summaryContext">{{ summaryContext }}</span>
        <BlTag v-if="firstLineText" variant="success">{{ firstLineText }}</BlTag>
        <BlTag v-if="glossaryCount" variant="warning">{{ t("glossaryMismatch", { p1: glossaryCount }) }}</BlTag>
      </div>

      <p v-if="highlightedGlossaryNotice" class="detail-crumb" data-glossary-cue-notice>{{ highlightedGlossaryNotice }}</p>
      <div v-if="badge !== 'accepted' || failureTrace || remediation" class="detail-hero-body">
        <p v-if="badge !== 'accepted'" class="detail-value">
          <span class="detail-reason-prefix">{{ t("diagnosticsReasonLabel", { defaultValue: "原因" }) }} · </span>{{ reasonText }}
        </p>
        <FailureLog v-if="failureTrace" :trace="failureTrace" />
        <div v-if="remediation" class="remediation-bar">
          <p class="remediation-copy">{{ t(remediation.titleKey, { defaultValue: remediation.titleFallback }) }}</p>
          <BlButton variant="primary" size="sm" @click="emit('navigate', remediation.targetGroup)">
            {{ t(remediation.actionKey, { defaultValue: remediation.actionFallback }) }}
          </BlButton>
        </div>
      </div>

      <div v-if="rows.length" class="detail-diff" role="table" :aria-label="comparisonTitle">
        <div class="diff-head" role="row">
          <span role="columnheader">{{ t("diagnosticsDetailCue", { defaultValue: "句号" }) }}</span>
          <span role="columnheader">{{ sourceHeading }}</span>
          <span role="columnheader">{{ targetHeading }}</span>
        </div>
        <div class="comparison-list" role="rowgroup">
          <div
            v-for="row in rows"
            :key="row.id"
            class="comparison-row diff-row"
            role="row"
            :class="{ 'is-focus': isHighlighted(row.id) }"
            :data-state="row.state"
            :data-highlighted="isHighlighted(row.id) ? 'true' : undefined"
          >
            <div class="diff-id" role="rowheader">
              <span class="diff-num">#{{ row.id }}</span>
              <BlTag v-if="isHighlighted(row.id)" variant="accent" class="diff-tag">
                {{ t("diagnosticsHighlightedCue", { defaultValue: "当前定位句" }) }}
              </BlTag>
              <BlTag v-if="showRowStateBadge(row)" :variant="rowStateVariant(row.state)" class="diff-tag">
                {{ rowStateLabel(row.state) }}
              </BlTag>
            </div>
            <div class="diff-cell" role="cell">
              <span class="diff-mobile-label" aria-hidden="true">{{ sourceHeading }}</span>
              <p v-if="row.card.source" class="comparison-text"><RubyText :segs="row.card.source" /></p>
              <p v-else class="comparison-text data-hint">–</p>
            </div>
            <div class="diff-cell" role="cell">
              <span class="diff-mobile-label" aria-hidden="true">{{ targetHeading }}</span>
              <p v-if="row.card.annotation" class="comparison-text"><RubyText :segs="row.card.annotation" /></p>
              <p v-else-if="row.card.target" class="comparison-text"><RubyText :segs="row.card.target" /></p>
              <p v-else-if="row.state === 'pending'" class="comparison-text data-hint">–</p>
              <p v-else class="comparison-text detail-missing">{{ t("diagnosticsRowMissing", { defaultValue: "缺少译文" }) }}</p>
              <p v-if="glossaryCueIds.has(row.id) || glossaryDetails.has(row.id)" class="data-hint" data-glossary-cue-warning>
                {{ glossaryDetails.get(row.id)?.length
                  ? t("glossaryMismatch", { p1: glossaryDetails.get(row.id)!.length })
                  : t("glossaryMismatchCue") }}
              </p>
              <ul v-if="glossaryDetails.get(row.id)?.length" class="glossary-mismatches">
                <li v-for="(mismatch, index) in glossaryDetails.get(row.id)" :key="`${mismatch.entityId}:${index}`">
                  <span>{{ glossaryMismatchText(mismatch.source, mismatch.target) }}</span>
                  <BlButton v-if="glossaryTarget(mismatch.entityId)" variant="text" size="sm"
                    data-open-glossary :disabled="glossaryOpening !== null"
                    :aria-label="t('glossaryDiagnosticOpenEntry', { defaultValue: '打开术语表，编辑 {{p1}} → {{p2}}', p1: mismatch.source, p2: mismatch.target })"
                    @click="openGlossaryEntry(mismatch.entityId)">
                    {{ t("glossaryDiagnosticOpen", { defaultValue: "打开术语表" }) }}
                  </BlButton>
                  <span v-else class="data-hint">{{ t("glossaryDiagnosticUnavailable", { defaultValue: "播放对应视频并使用相同语言对后，可打开此词条。" }) }}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
      <p v-if="glossaryOpenError" class="data-error" role="alert">{{ t("glossaryDiagnosticOpenFailed", { defaultValue: "播放上下文已变化或术语表无法打开。请返回当前播放后重试。" }) }}</p>
      <p v-if="rowsCountText" class="detail-diff-count detail-crumb">{{ rowsCountText }}</p>
    </section>

    <section class="detail-section detail-raw" aria-labelledby="diagnostic-raw-title">
      <h2 id="diagnostic-raw-title" class="data-label">{{ t("diagnosticsDetailRawTitle", { defaultValue: "原始报文与 JSON 树" }) }}</h2>
      <div v-if="hasPayload && captureKnown && captureEnabled" class="bl2-card detail-disclosure-card">
        <div class="detail-raw-row">
          <div class="detail-raw-copy">
            <strong>{{ t("diagnosticsShowRawPayload", { defaultValue: "查看原始请求与响应报文" }) }}</strong>
            <span>{{ t("diagnosticsShowRawPayloadHint", { defaultValue: "展开后可查看完整模型请求、响应与 JSON 树" }) }}</span>
          </div>
          <BlButton variant="secondary" size="sm" :aria-expanded="rawExpanded" aria-controls="diagnostic-raw-payload" @click="rawExpanded = !rawExpanded">
            {{ rawExpanded
              ? t("diagnosticsDetailCollapseRaw", { defaultValue: "收起" })
              : t("diagnosticsDetailExpandRaw", { defaultValue: "展开报文" }) }}
          </BlButton>
        </div>
        <div id="diagnostic-raw-payload" :hidden="!rawExpanded">
          <section v-if="rawExpanded" class="payload-view" role="group" :aria-label='t("diagnosticsPayloadArea", { defaultValue: "报文" })'>
            <div class="payload-controls">
              <div class="payload-tools">
                <BlSegmented
                  :aria-label='t("diagnosticsPayloadArea", { defaultValue: "报文" })'
                  :model-value="area"
                  :options="areaOptions"
                  @update:model-value="setArea"
                />
                <BlSegmented
                  :aria-label='t("diagnosticsPayloadFormat", { defaultValue: "报文视图" })'
                  :model-value="format"
                  :options="formatOptions"
                  @update:model-value="setFormat"
                />
              </div>
              <BlButton variant="secondary" size="sm" :disabled="!resolved.text" @click="copy">
                {{ t("diagnosticsCopyCurrent", { defaultValue: "复制当前视图" }) }}
              </BlButton>
            </div>
            <p v-if="invalidFormat" class="data-hint">
              {{ t("diagnosticsInvalidJsonFallback", { defaultValue: "当前内容不是合法 JSON，已保持原文视图。" }) }}
            </p>
            <p v-if="copyFeedback" role="status" class="data-hint">{{ copyFeedback }}</p>
            <div class="payload-body">
              <JsonTree v-if="format === 'tree' && resolved.parsed !== null" :value="resolved.parsed" />
              <pre v-else-if="resolved.text" class="payload-pre">{{ resolved.text }}</pre>
              <p v-else class="data-hint">{{ emptyText }}</p>
            </div>
          </section>
        </div>
      </div>
      <div v-else class="detail-raw-notice">
        <div class="detail-raw-copy" role="status">
          <span v-if="!hasPayload">{{ t("diagnosticsDetailRawUnavailable", { defaultValue: "此请求没有保存原始报文。" }) }}</span>
          <span v-if="!captureKnown">{{ t("diagnosticsPreferenceUnknown", { defaultValue: "无法读取采集偏好" }) }}</span>
          <span v-else-if="!captureEnabled && hasPayload">{{ t("diagnosticsDetailRawRetained", { defaultValue: "开启记录后可查看此请求已保存的原始报文。" }) }}</span>
          <span v-else-if="!captureEnabled">{{ t("diagnosticsDetailRawFuture", { defaultValue: "开启后将记录后续请求。" }) }}</span>
        </div>
        <BlButton v-if="captureKnown && !captureEnabled" variant="text" size="sm" @click="emit('enableCapture')">
          {{ t("diagnosticsDetailEnableCapture", { defaultValue: "开启记录" }) }} ›
        </BlButton>
      </div>
      <p v-if="captureError" class="data-error" role="alert">{{ t("diagnosticsPreferenceSaveFailed") }}</p>
    </section>

    <section v-if="timeline.length" class="detail-section" aria-labelledby="diagnostic-detail-timeline">
      <div class="section-head-row">
        <h2 id="diagnostic-detail-timeline" class="data-label">{{ t("diagnosticsTimelineTitle", { defaultValue: "执行阶段时间轴" }) }}</h2>
        <span v-if="timeText" class="detail-crumb">{{ timeText }}</span>
      </div>
      <ol class="detail-hero-timeline">
        <li v-for="(step, idx) in timeline" :key="step.id" class="timeline-inline-item">
          <span v-if="idx > 0" class="timeline-arrow" aria-hidden="true">→</span>
          <span class="bl2-tag timeline-pill" :data-state="step.state">
            <span class="bl2-dot" :data-tone="timelineDotTone(step.state)" aria-hidden="true" />
            <span class="timeline-label">{{ t(step.labelKey, { defaultValue: step.fallback }) }}</span>
            <span v-if="step.meta" class="timeline-meta">{{ step.meta }}</span>
          </span>
        </li>
      </ol>
    </section>

    <section v-if="context.length" class="detail-section" aria-labelledby="diagnostic-context-title">
      <h2 id="diagnostic-context-title" class="data-label">{{ t("diagnosticsKnownContext", { defaultValue: "已知原文上下文" }) }}</h2>
      <ol class="context-list bl2-well">
        <li v-for="line in context" :key="line.key" class="bl2-well-row static context-row">
          <span aria-hidden="true" />
          <div class="context-copy">
            <span>{{ line.source }}</span>
            <span v-if="line.translation" class="context-translation">— {{ line.translation }}</span>
          </div>
          <span aria-hidden="true" />
        </li>
      </ol>
    </section>

    <section class="detail-section" aria-labelledby="diagnostic-source-title">
      <h2 id="diagnostic-source-title" class="data-label">{{ t("diagnosticsSource", { defaultValue: "来源" }) }}</h2>
      <p v-if="!source.length" class="data-hint">{{ t("diagnosticsSourceEmpty", { defaultValue: "此记录没有来源信息。" }) }}</p>
      <div v-else class="bl2-card source-card">
        <dl class="source-list">
          <template v-for="entry in source" :key="entry.key">
            <dt class="data-label">{{ t(entry.labelKey, { defaultValue: entry.fallback }) }}</dt>
            <dd>{{ entry.value }}</dd>
          </template>
        </dl>
      </div>
    </section>

    <section v-if="providerCalls.length" class="detail-section" aria-labelledby="diagnostic-provider-calls-title">
      <h2 id="diagnostic-provider-calls-title" class="data-label">{{ t("diagnosticsProviderCalls", { defaultValue: "Model API calls" }) }}</h2>
      <ol class="provider-call-list">
        <li v-for="call in providerCalls" :key="call.index" class="bl2-card provider-call-card">
          <div class="tele-head">
            <div class="tele-head-main">
              <strong class="provider-call-kind">{{ providerCallKindLabel(call.kind) }}</strong>
              <BlTag :variant="call.outcome === 'http_success' ? 'success' : (call.outcome === 'pending' || call.outcome === 'awaiting_response') ? 'warning' : 'error'">
                {{ providerCallOutcomeLabel(call.outcome) }}<template v-if="call.status !== null"> · HTTP {{ call.status }}</template>
              </BlTag>
            </div>
            <span
              class="detail-crumb"
              :title='t("diagnosticsProviderCallUsage", { defaultValue: "Usage status" })'
            >
              {{ t("diagnosticsUsageTotalTokens", { defaultValue: "Total tokens" }) }} {{ call.totalTokens === null ? "–" : providerCallNumber(call.totalTokens) }} · {{ providerCallUsageLabel(call.usageStatus) }}
            </span>
          </div>
          <dl class="tele-grid">
            <div class="tele-cell">
              <dt class="tele-cell-label">{{ t("diagnosticsProviderCallSentences", { defaultValue: "Sentences" }) }}</dt>
              <dd class="tele-cell-value tele-mono">{{ call.itemCount === null ? "–" : providerCallNumber(call.itemCount) }}</dd>
            </div>
            <div class="tele-cell">
              <dt class="tele-cell-label">{{ t("diagnosticsProviderCallDuration", { defaultValue: "Duration" }) }}</dt>
              <dd class="tele-cell-value tele-mono">{{ call.durationMs === null ? "–" : `${providerCallNumber(call.durationMs)} ms` }}</dd>
            </div>
            <div class="tele-cell">
              <dt class="tele-cell-label">{{ t("diagnosticsUsageInputTokens", { defaultValue: "Input tokens" }) }}</dt>
              <dd class="tele-cell-value tele-mono">{{ call.inputTokens === null ? "–" : providerCallNumber(call.inputTokens) }}</dd>
            </div>
            <div class="tele-cell">
              <dt class="tele-cell-label">{{ t("diagnosticsUsageOutputTokens", { defaultValue: "Output tokens" }) }}</dt>
              <dd class="tele-cell-value tele-mono">{{ call.outputTokens === null ? "–" : providerCallNumber(call.outputTokens) }}</dd>
            </div>
          </dl>
        </li>
      </ol>
    </section>

    <section class="detail-section" aria-labelledby="diagnostic-attempts-title">
      <h2 id="diagnostic-attempts-title" class="data-label">{{ t("diagnosticsRelatedAttempts", { defaultValue: "相关尝试" }) }}</h2>
      <ul class="attempt-list bl2-well">
        <li v-for="row in attempts" :key="String(row.id)">
          <button type="button" class="attempt-row" @click="emit('openRelated', String(row.id))">
            <span class="bl2-dot" :data-tone="badgeDotTone(attemptBadge(row))" aria-hidden="true" />
            <span class="attempt-label">{{ relatedAttemptLabel(row, t) }}</span>
            <span class="attempt-aside">
              <span class="record-status" :class="attemptBadge(row)">{{ attemptStatus(row) }}</span>
              <span class="record-chevron" aria-hidden="true">›</span>
            </span>
          </button>
        </li>
      </ul>
    </section>

  </article>
</template>

<style scoped>
.detail-page { container-type: inline-size; }
[data-glossary-cue-notice] { margin: 0; padding: 10px 18px; }
.glossary-mismatches { margin: 6px 0 0; padding-inline-start: 18px; color: var(--bl2-muted); font-size: 12.5px; overflow-wrap: anywhere; }
.glossary-mismatches li { margin-block: 6px; }
.glossary-mismatches li > span { display: block; }
.detail-summary-head,
.detail-summary-band,
.detail-raw-row,
.detail-raw-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.detail-summary-head { padding: 14px 18px; }
.detail-summary-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.detail-hero-title { font-size: 15px; }
.detail-summary-tag { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.detail-summary-band {
  padding: 10px 18px;
  border-top: 1px solid var(--bl2-rule);
  color: var(--bl2-muted);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.detail-hero-body { border-top: 1px solid var(--bl2-rule); }
.detail-diff { border-top: 1px solid var(--bl2-rule); }
.detail-diff .diff-head,
.detail-diff .diff-row {
  grid-template-columns: 56px repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 9px 14px;
}
.detail-diff .diff-head {
  background: color-mix(in srgb, var(--bl2-muted) 5%, transparent);
  font-size: 11.5px;
}
.detail-diff .comparison-text { font-size: 12.5px; }
.diff-num { overflow-wrap: anywhere; }
.diff-mobile-label { display: none; }
.detail-diff-count { margin: 0; padding: 8px 14px; border-top: 1px solid var(--bl2-rule); }
.detail-raw-row { padding: 12px 18px; }
.detail-raw-notice {
  padding: 9px 12px;
  border: 1px dashed var(--bl2-rule-2);
  border-radius: var(--bl2-ref-radius-sm);
  background: color-mix(in srgb, var(--bl2-muted) 5%, transparent);
}
.detail-raw-copy {
  display: grid;
  flex: 1 1 220px;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.detail-raw-copy strong { font-size: 13px; }
.detail-raw-copy span { color: var(--bl2-muted); font-size: 12px; }
.detail-raw .payload-view { padding: 12px 18px; border-top: 1px solid var(--bl2-rule); }
.detail-hero-timeline { padding: 0; border: 0; }
@container (max-width: 390px) {
  .detail-diff .diff-head {
    position: absolute;
    display: grid;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .detail-diff .diff-row { grid-template-columns: 1fr; gap: 6px; }
  .diff-mobile-label { display: block; color: var(--bl2-subtle); font-size: 11.5px; font-weight: 700; }
}
</style>
