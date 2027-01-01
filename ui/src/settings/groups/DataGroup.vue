<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { DiagnosticRecordRef, PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { queryDiagnostics } from "@/lib/runtime";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import GroupHeader from "../GroupHeader.vue";
import { useSettingsContext } from "../context";
import type { GroupId } from "../groups";
import { openDetail as enterDetail, type ScrollPort } from "./dataView";
import DiagnosticDetail from "../usage/DiagnosticDetail.vue";
import DiagnosticsPanel from "../usage/DiagnosticsPanel.vue";
import CurrentPlayback from "../usage/CurrentPlayback.vue";
import { useDiagnostics } from "../usage/useDiagnostics";
import type { DiagnosticRecord } from "../usage/reasons";

const emit = defineEmits<{ attention: [value: boolean] }>();

const { t } = useTranslation();
const settingsContext = useSettingsContext();
const { store } = settingsContext;
const settings = computed(() => store.settings.value);
const activeProvider = computed(() => {
  const id = settings.value?.aiProviderId ?? "";
  const list = store.providers?.value ?? [];
  return (id ? list.find((item) => item.id === id) : undefined) ?? null;
});
const diagnostics = useDiagnostics({ autoStartHistory: false });
const isDrawer = Boolean(settingsContext.drawerAppearance);
const primaryRequest = ref<DiagnosticRecordRef | null>(null);
const relatedRequest = ref<DiagnosticRecordRef | null>(null);
const highlightCueId = ref<string | null>(null);
const confirmCapture = ref(false);
const captureTrigger = shallowRef<HTMLElement>();
const historyVisible = ref(false);
const mainPosition = ref(0);
const playback = ref<PlaybackDiagnosticsState | null>(null);
const mediaId = ref<string | null>(null);
const movieProblems = ref<DiagnosticRecord[]>([]);
const movieProblemsState = ref<"loading" | "ready" | "error">("ready");
const reasonState = ref<"loading" | "missing" | "error" | null>(null);
let reasonAttempt = 0;
let advancedReturnSelector = "[data-history-toggle]";

function acceptPlayback(state: PlaybackDiagnosticsState | null, id: string | null): void {
  playback.value = state;
  mediaId.value = id;
  emit("attention", state?.failure?.classification === "user_action");
}

watch([mediaId, () => diagnostics.list.value.version], async ([id], _previous, onCleanup) => {
  if (!isDrawer) return;
  let current = true;
  onCleanup(() => { current = false; });
  if (movieProblems.value.some((record) => record.mediaId !== id)) movieProblems.value = [];
  movieProblemsState.value = id ? "loading" : "ready";
  if (!id) return;
  const recent: DiagnosticRecord[] = [];
  let cursor: unknown;
  do {
    const result = await queryDiagnostics({ filter: "abnormal", search: id, limit: 30, cursor });
    if (!current) return;
    if (result.ok !== true || !Array.isArray(result.records)) {
      movieProblemsState.value = "error";
      return;
    }
    for (const record of result.records as DiagnosticRecord[]) {
      if (record.mediaId === id && record.task !== "connectivity") recent.push(record);
      if (recent.length === 3) break;
    }
    cursor = result.nextCursor;
  } while (cursor && recent.length < 3);
  movieProblems.value = recent;
  movieProblemsState.value = "ready";
});
const detailRecord = computed(() => diagnostics.detail.value);
const detailOpen = computed(() => diagnostics.selectedId.value !== null);

const page = ref<HTMLElement | null>(null);
let detailFocusIntent: HTMLElement | null = null;
let focusDocument: Document | null = null;
let focusWindow: Window | null = null;
let listFocusId: string | null = null;

function rememberFocusIntent(): void {
  detailFocusIntent = page.value?.ownerDocument.activeElement as HTMLElement | null;
}

function focusDetailEntry(intent: HTMLElement | null): void {
  const root = page.value;
  const doc = root?.ownerDocument;
  const active = doc?.activeElement;
  if (!intent || !doc || (active !== intent && active !== doc.body && active !== doc.documentElement)) return;
  const target = root?.querySelector<HTMLElement>("[data-diagnostic-detail-heading]")
    ?? root?.querySelector<HTMLElement>("[data-diagnostic-back]");
  if (!target) return;
  detailFocusIntent = target;
  target.focus({ preventScroll: true });
}

function onDocumentFocusIn(event: FocusEvent): void {
  if (detailFocusIntent && event.target !== detailFocusIntent
    && event.target !== focusDocument?.body && event.target !== focusDocument?.documentElement) detailFocusIntent = null;
}


function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target;
  if (detailFocusIntent && target !== detailFocusIntent && !detailFocusIntent.contains(target as Node)) {
    detailFocusIntent = null;
  }
}

function onWindowBlur(): void {
  detailFocusIntent = null;
}

onMounted(() => {
  focusDocument = page.value?.ownerDocument ?? null;
  focusWindow = focusDocument?.defaultView ?? null;
  focusDocument?.addEventListener("focusin", onDocumentFocusIn);
  focusDocument?.addEventListener("pointerdown", onDocumentPointerDown);
  focusWindow?.addEventListener("blur", onWindowBlur);
});
onUnmounted(() => {
  focusDocument?.removeEventListener("focusin", onDocumentFocusIn);
  focusDocument?.removeEventListener("pointerdown", onDocumentPointerDown);
  focusWindow?.removeEventListener("blur", onWindowBlur);
  detailFocusIntent = null;
  reasonAttempt++;
});

function focusAfterSelection(id: string): void {
  const intent = detailFocusIntent;
  if (!intent) return;
  void nextTick(() => {
    if (diagnostics.selectedId.value === id && detailFocusIntent === intent) focusDetailEntry(intent);
  });
}

watch(() => diagnostics.selectedId.value, (id) => {
  if (id !== null) focusAfterSelection(id);
}, { flush: "post" });

watch(detailRecord, (record, previous) => {
  if (!record || previous) return;
  const root = page.value;
  const placeholder = root?.querySelector<HTMLElement>("[data-diagnostic-back]");
  const doc = root?.ownerDocument;
  if (!placeholder || doc?.activeElement !== placeholder || detailFocusIntent !== placeholder) return;

  void nextTick(() => {
    const currentRoot = page.value;
    const currentDocument = currentRoot?.ownerDocument;
    if (!currentRoot || !currentDocument || detailFocusIntent !== placeholder) return;
    const active = currentDocument.activeElement;
    if (active !== placeholder && active !== currentDocument.body && active !== currentDocument.documentElement) return;
    focusDetailEntry(placeholder);
  });
}, { flush: "pre" });

function applyDrawerSelection(): void {
  const selection = settingsContext.consumeDrawerDiagnostic();
  if (!selection) return;
  primaryRequest.value = selection.primary;
  relatedRequest.value = selection.related ?? null;
  highlightCueId.value = selection.cueId ?? null;
  const id = String(selection.primary.id);
  listFocusId = id;
  historyVisible.value = false;
  reasonAttempt++;
  reasonState.value = null;
  rememberFocusIntent();
  scroll.write(0);
  void diagnostics.selectRecord(selection.primary.id, selection.primary.generation);
  focusAfterSelection(id);
}
onMounted(applyDrawerSelection);
watch(settingsContext.drawerDiagnostic, applyDrawerSelection);

/** 阅读位置：进入详情前记下整页滚动量，返回列表后恢复 */
const readingPosition = ref(0);
const scroll: ScrollPort = {
  read: () => globalThis.scrollY ?? 0,
  write: (top) => globalThis.scrollTo?.({ top }),
};

function openDetail(id: string): void {
  listFocusId = id;
  const row = page.value?.querySelector<HTMLElement>(`[data-diagnostic-id="${id}"]`);
  detailFocusIntent = row ?? page.value?.ownerDocument.activeElement as HTMLElement | null;
  primaryRequest.value = null;
  relatedRequest.value = null;
  highlightCueId.value = null;
  enterDetail(id, diagnostics, scroll, readingPosition);
}
async function backToList(): Promise<void> {
  primaryRequest.value = null;
  relatedRequest.value = null;
  highlightCueId.value = null;
  const unavailable = diagnostics.detailState.value === "unavailable";
  diagnostics.clearDetail();
  if (historyVisible.value) await diagnostics.refreshNow();
  await nextTick();
  if (diagnostics.selectedId.value !== null || !page.value) return;
  scroll.write(readingPosition.value);
  detailFocusIntent = null;
  const root = page.value;
  const origin = listFocusId;
  const row = unavailable || origin === null ? null
    : Array.from(root?.querySelectorAll<HTMLElement>("[data-diagnostic-id]") ?? [])
      .find((item) => item.getAttribute("data-diagnostic-id") === origin) ?? null;

  const search = root?.querySelector<HTMLElement>("[data-diagnostic-search-toggle]")
    ?? root?.querySelector<HTMLElement>("[data-diagnostic-search]");
  const target = unavailable ? search : row ?? search;
  const fallback = root?.querySelector<HTMLElement>("[data-history-toggle]");
  (target ?? fallback)?.focus({ preventScroll: true });
}
function openRequest(request: DiagnosticRecordRef): void {
  rememberFocusIntent();
  void diagnostics.selectRecord(request.id, request.generation);
}
function openRelated(id: string): void {
  primaryRequest.value = null;
  relatedRequest.value = null;
  highlightCueId.value = null;
  listFocusId = id;
  rememberFocusIntent();
  void diagnostics.selectRecord(id, diagnostics.list.value.generation ?? undefined);
}
function leaveDetail(): void {
  void backToList();
}
function retryDetail(): void {
  void diagnostics.retryDetail();
}
function requestCapture(): void {
  captureTrigger.value = page.value?.ownerDocument.activeElement as HTMLElement | undefined;
  confirmCapture.value = true;
}
async function enableCapture(): Promise<void> {
  confirmCapture.value = false;
  await diagnostics.setCapture(true);
}
function navigateGroup(group: GroupId): void {
  settingsContext.selectGroup?.(group);
}
function openChangeModel(): void {
  if (settingsContext.requestChangeModel) settingsContext.requestChangeModel();
  else navigateGroup("ai");
}
function toggleAdvanced(next: boolean, trigger?: HTMLElement): void {
  if (next === historyVisible.value) return;
  reasonAttempt++;
  reasonState.value = null;
  if (next) {
    mainPosition.value = scroll.read();
    const originId = trigger?.getAttribute("data-diagnostic-id");
    advancedReturnSelector = originId && /^\d+$/.test(originId) ? `[data-diagnostic-id="${originId}"]`
      : trigger?.hasAttribute("data-open-history") ? "[data-open-history]" : "[data-history-toggle]";
    diagnostics.startHistory();
  }
  historyVisible.value = next;
  void nextTick(() => {
    if (historyVisible.value !== next || detailOpen.value) return;
    scroll.write(next ? 0 : mainPosition.value);
    const target = next ? page.value?.querySelector<HTMLElement>("[data-advanced-heading]")
      : page.value?.querySelector<HTMLElement>(advancedReturnSelector)
        ?? page.value?.querySelector<HTMLElement>("[data-history-toggle]");
    target?.focus({ preventScroll: true });
  });
}
async function openPlaybackReason(): Promise<void> {
  const batchId = playback.value?.failure?.batchId;
  const id = mediaId.value;
  if (reasonState.value === "loading") return;
  if (!id || !batchId) {
    reasonState.value = "missing";
    return;
  }
  const attempt = ++reasonAttempt;
  const trigger = page.value?.ownerDocument.activeElement as HTMLElement | null;
  reasonState.value = "loading";
  let result = await queryDiagnostics({ filter: "abnormal", search: batchId, limit: 30 });
  if (attempt !== reasonAttempt) return;
  if (mediaId.value !== id || playback.value?.failure?.batchId !== batchId) {
    reasonState.value = null;
    return;
  }
  if (result.ok !== true || !Array.isArray(result.records)) {
    reasonState.value = "error";
    return;
  }
  let exact = (result.records as DiagnosticRecord[]).find((record) =>
    record.mediaId === id && record.batchId === batchId && record.task === "translation");
  if (!exact) {
    const allResult = await queryDiagnostics({ filter: "all", search: batchId, limit: 30 });
    if (attempt !== reasonAttempt) return;
    if (mediaId.value !== id || playback.value?.failure?.batchId !== batchId) {
      reasonState.value = null;
      return;
    }
    if (allResult.ok === true && Array.isArray(allResult.records)) {
      result = allResult;
      exact = (allResult.records as DiagnosticRecord[]).find((record) =>
        record.mediaId === id && record.batchId === batchId && record.task === "translation");
    }
  }
  if (!exact || !Number.isSafeInteger(result.generation)) {
    reasonState.value = "missing";
    return;
  }
  reasonState.value = null;
  detailFocusIntent = trigger;
  listFocusId = String(exact.id);
  readingPosition.value = scroll.read();
  scroll.write(0);
  void diagnostics.selectRecord(exact.id, Number(result.generation));
}
watch([mediaId, () => playback.value?.failure?.batchId], () => {
  reasonAttempt++;
  reasonState.value = null;
});

</script>

<template>
  <section
    ref="page"
    class="data-group"
    :aria-labelledby="detailOpen ? (detailRecord ? 'diagnostic-detail-title' : 'diagnostic-detail-fallback-title') : (historyVisible ? 'diagnostics-advanced-title' : 'group-data-title')"
  >
    <GroupHeader
      v-if="!detailOpen && !historyVisible"
      id="group-data-title"
      :title='t("groupDataTitle")'
      :lead='t(isDrawer ? "groupDataDrawerLead" : "groupDataLead")'
    />

    <CurrentPlayback
      v-show="!historyVisible && !detailOpen"
      :active="!historyVisible && !detailOpen"
      :drawer="isDrawer"
      :provider-name="activeProvider?.name ?? ''"
      :provider-model="activeProvider?.model ?? ''"
      @navigate="navigateGroup"
      @change-model="openChangeModel"
      @status="acceptPlayback"
      @open-reason="openPlaybackReason"
    />

    <template v-if="detailOpen">
      <DiagnosticDetail
        v-if="detailRecord"
        :record="detailRecord"
        :related-attempts="diagnostics.relatedAttempts.value"
        :highlight-cue-id="highlightCueId"
        :from-history="historyVisible"
        :capture-enabled="diagnostics.enabled.value"
        :capture-known="diagnostics.preferenceKnown.value"
        :capture-error="diagnostics.notice.value?.key === 'diagnosticsPreferenceSaveFailed'"
        @enable-capture="requestCapture"
        @back="backToList"
        @navigate="navigateGroup"
        @change-model="openChangeModel"
        @open-related="openRelated"
      />
      <template v-else>
        <div class="detail-nav">
          <BlButton variant="text" size="sm" data-diagnostic-back @click="leaveDetail()">
            ← {{ t(historyVisible ? "diagnosticsBackToAdvanced" : "diagnosticsBackToList") }}
          </BlButton>
          <span id="diagnostic-detail-fallback-title" class="detail-crumb">
            {{ t("groupDataTitle") }}
            <template v-if="historyVisible"> › {{ t("diagnosticsAdvancedTitle") }} </template>
            › #{{ diagnostics.selectedId.value }}
          </span>
        </div>
        <BlNotice
          v-if="diagnostics.detailState.value === 'unavailable'"
          state="warning"
          :message='t("diagnosticsDetailFailed")'
        />
        <BlNotice
          v-else-if="diagnostics.detailState.value === 'error'"
          state="error"
          :message='t("diagnosticsDetailLoadFailed")'
        >
          <template #action>
            <BlButton size="sm" @click="retryDetail()">
              {{ t("diagnosticsDetailRetry") }}
            </BlButton>
          </template>
        </BlNotice>
        <p v-else class="data-hint" aria-busy="true">
          {{ t("diagnosticsLoadingDetail") }}
        </p>
      </template>
      <div v-if="primaryRequest || relatedRequest" class="detail-nav">
        <BlButton
          v-if="primaryRequest && diagnostics.selectedId.value !== String(primaryRequest.id)"
          variant="text"
          size="sm"
          @click="openRequest(primaryRequest)"
        >
          {{ primaryRequest.task === "translation"
            ? t("diagnosticsViewTranslationRequest")
            : t("diagnosticsViewAnnotationRequest") }}
        </BlButton>
        <BlButton
          v-if="relatedRequest && diagnostics.selectedId.value !== String(relatedRequest.id)"
          variant="text"
          size="sm"
          @click="openRequest(relatedRequest)"
        >
          {{ t("diagnosticsRelatedAnnotationRequest") }}
        </BlButton>
      </div>
      <BlConfirmDialog v-model:open="confirmCapture" :title="t('diagnosticsDeveloperMode')"
        :description="t('diagnosticsCaptureRawHint')" :confirm-label="t('diagnosticsDetailEnableCapture')"
        :cancel-label="t('commonCancel')" :trigger="captureTrigger" @confirm="enableCapture" />
    </template>

    <template v-else>
      <p v-if="!historyVisible && reasonState" class="data-hint" role="status">
        {{ t(reasonState === 'loading' ? 'diagnosticsLoadingDetail' : reasonState === 'error' ? 'diagnosticsDetailLoadFailed' : 'diagnosticsPlaybackReasonMissing') }}
      </p>
      <DiagnosticsPanel
        :diagnostics="diagnostics"
        :history-visible="historyVisible"
        :drawer="isDrawer"
        :movie-problems="movieProblems"
        :movie-problems-state="movieProblemsState"
        @update:history-visible="toggleAdvanced"
        @open="openDetail"
        @navigate="navigateGroup"
      />
    </template>
  </section>
</template>

<style scoped>
.data-group {
  display: grid;
  gap: var(--settings-status-gap, 22px);
  min-width: 0;
}
.data-group > :deep(.group-head) { margin-bottom: 0; }
</style>
