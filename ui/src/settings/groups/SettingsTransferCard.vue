<!--
[INPUT]: 设置转移合同、设置 store 与确认框。
[OUTPUT]: 导出设置和确认、取消、重试导入的界面。
[POS]: 设置页备份区负责文件校验与用户确认。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { useTranslation } from "i18next-vue";
import {
  exportNonSecretSettingsWithReport,
  parseAndValidateSettingsImport,
  planSettingsImport,
  settingsExportFilename,
  type ExportedProvider,
  type SettingsImportErrorCode,
  type SettingsImportPatch,
  type SettingsImportPlan,
} from "../../../../extension/src/settingsTransfer";
import { defaultEndpoint } from "../../../../extension/src/providerProtocol";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { useSettingsContext } from "../context";
import { downloadBlob, downloadJson, ExportError } from "../usage/exportAll";

interface TransferNotice {
  state: "success" | "warning" | "error";
  key: string;
  detail?: string;
  params?: Record<string, string | number>;
}

const { t } = useTranslation();
const { store } = useSettingsContext();
const settings = computed(() => store.settings.value);
const fileInput = shallowRef<HTMLInputElement>();
const busy = ref(false);
const notice = ref<TransferNotice | null>(null);
const confirmingImport = ref(false);
const importTrigger = shallowRef<HTMLElement>();
const pendingImport = shallowRef<SettingsImportPatch | null>(null);
const pendingProviders = shallowRef<ExportedProvider[]>([]);
const pendingSchemaVersion = ref<1 | 2 | undefined>(undefined);
const pendingPlan = shallowRef<SettingsImportPlan | null>(null);

const SUBTITLE_KEYS = new Set([
  "enabled",
  "myLanguage",
  "secondSubtitle",
  "firstSubtitleOnTop",
  "translationOnly",
  "aiJapaneseRuby",
  "uiLanguage",
]);
const AI_DEFAULT_KEYS = new Set([
  "aiTargetLanguage",
  "aiSource",
  "aiProviderId",
  "aiContextCount",
  "aiStyleGuide",
  "aiGlossaryEnabled",
  "aiGlossaryInferenceEnabled",
  "aiGlossaryPlotEnabled",
  "aiGlossarySources",
  "aiWaitForFirstSubtitle",
]);

const CATEGORY_META = [
  { id: "subtitles", key: "settingsTransferGroupSubtitles" },
  { id: "appearance", key: "settingsTransferGroupAppearance" },
  { id: "ai", key: "settingsTransferGroupAi" },
  { id: "sitesCache", key: "settingsTransferGroupSitesCache" },
] as const;

const importKeys = computed(() => Object.keys(pendingImport.value ?? {}).filter((key) =>
  key !== "aiProviderId" || pendingImport.value?.aiProviderId !== "",
));
const importFieldCount = computed(() => importKeys.value.length);
const importFieldSummary = computed(() => {
  const counts: Record<(typeof CATEGORY_META)[number]["id"], number> = {
    subtitles: 0,
    appearance: 0,
    ai: 0,
    sitesCache: 0,
  };
  for (const key of importKeys.value) {
    if (SUBTITLE_KEYS.has(key)) counts.subtitles += 1;
    else if (key.startsWith("primary") || key.startsWith("secondary")) counts.appearance += 1;
    else if (AI_DEFAULT_KEYS.has(key)) counts.ai += 1;
    else counts.sitesCache += 1;
  }
  return CATEGORY_META
    .filter((category) => counts[category.id] > 0)
    .map((category) => t(category.key, { p1: counts[category.id] }))
    .join(" · ");
});

function serviceHost(item: { endpoint: string; apiKind: "chat_completions" | "responses" }): string {
  const raw = item.endpoint || defaultEndpoint(item.apiKind);
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

const skippedServiceNames = computed(() =>
  (pendingPlan.value?.providersSkipped ?? []).map((item) => item.name || t("providerUnnamed")).join(", "),
);

const noticeMessage = computed(() => {
  const current = notice.value;
  if (!current) return "";
  const base = current.params ? t(current.key, current.params) : t(current.key);
  return current.detail ? `${base} (${current.detail})` : base;
});

const ERROR_KEYS: Readonly<Record<SettingsImportErrorCode, string>> = {
  invalid_json: "settingsTransferErrJson",
  invalid_structure: "settingsTransferErrStructure",
  unsupported_version: "settingsTransferErrVersion",
  contains_secrets: "settingsTransferErrSecrets",
  unknown_key: "settingsTransferErrUnknownKey",
  invalid_value: "settingsTransferErrInvalidValue",
};

async function exportSettings(): Promise<void> {
  if (!settings.value || busy.value) return;
  busy.value = true;
  notice.value = null;
  try {
    const report = exportNonSecretSettingsWithReport({
      ...settings.value,
      providers: store.providers.value,
    });
    const text = `${JSON.stringify(report.payload, null, 2)}\n`;
    const filename = settingsExportFilename();
    const outcome = await downloadJson(filename, text).catch((error: unknown) => {
      if (!(error instanceof ExportError) || error.code !== "handoff") throw error;
      downloadBlob(filename, text);
      return "browser_fallback" as const;
    });
    if (outcome === "browser_fallback") {
      notice.value = { state: "warning", key: "settingsTransferExportFallback" };
      return;
    }
    if (report.skippedProviders.length > 0 && outcome !== "handed_off") {
      notice.value = {
        state: "warning",
        key: "settingsTransferExportDoneSkippedProviders",
        params: {
          count: report.skippedProviders.length,
          p1: report.skippedProviders.length,
          p2: report.skippedProviders.map((item) => item.name || item.id).join(", "),
        },
      };
      return;
    }
    notice.value = outcome === "handed_off"
      ? { state: "success", key: "settingsTransferExportHandedOff" }
      : { state: "success", key: "settingsTransferExportDone" };
  } catch {
    notice.value = { state: "error", key: "settingsTransferExportFailed" };
  } finally {
    busy.value = false;
  }
}

function chooseFile(event: MouseEvent): void {
  if (busy.value) return;
  notice.value = null;
  importTrigger.value = event.currentTarget as HTMLElement;
  fileInput.value?.click();
}

async function importText(rawText: string): Promise<void> {
  const parsed = parseAndValidateSettingsImport(rawText);
  if (!parsed.ok) {
    notice.value = {
      state: "error",
      key: ERROR_KEYS[parsed.errorCode],
      detail: parsed.detail,
    };
    return;
  }
  pendingImport.value = parsed.settings;
  pendingProviders.value = parsed.providers;
  pendingSchemaVersion.value = parsed.schemaVersion;
  pendingPlan.value = planSettingsImport(
    parsed,
    store.providers.value,
    settings.value?.aiProviderId ?? "",
    settings.value?.sites,
    settings.value?.aiCacheMode,
    settings.value?.guidance,
  );
  importTrigger.value = typeof document !== "undefined" && document.activeElement instanceof HTMLElement
    ? document.activeElement
    : undefined;
  confirmingImport.value = true;
}

async function confirmImport(): Promise<void> {
  const pending = pendingImport.value;
  if (!pending || busy.value) return;
  busy.value = true;
  notice.value = null;
  try {
    const result = pendingProviders.value.length > 0
      ? await store.importSettings(pending, pendingProviders.value, pendingSchemaVersion.value)
      : await store.importSettings(pending, undefined, pendingSchemaVersion.value);
    if (!result.ok && !("unconfirmed" in result)) {
      notice.value = { state: "error", key: "settingsTransferSaveFailed" };
      return;
    }
    if (!result.ok) {
      notice.value = { state: "warning", key: "settingsTransferImportUnconfirmed" };
    } else if ("verified" in result) {
      notice.value = { state: "success", key: "settingsTransferImportVerified" };
    } else {
      const added = result.addedProviders ?? 0;
      const pendingSecrets = result.pendingSecretProviders ?? 0;
      if (result.skippedProviderId) {
        notice.value = { state: "success", key: "settingsTransferImportDoneSkippedProvider" };
      } else if (added > 0 && pendingSecrets > 0) {
        notice.value = {
          state: "success",
          key: "settingsTransferImportDoneServicesPending",
          params: { count: added, p1: added, p2: pendingSecrets },
        };
      } else if (added > 0) {
        notice.value = {
          state: "success",
          key: "settingsTransferImportDoneServices",
          params: { count: added, p1: added },
        };
      } else {
        notice.value = { state: "success", key: "settingsTransferImportDone" };
      }
    }
    confirmingImport.value = false;
    pendingImport.value = null;
    pendingProviders.value = [];
    pendingSchemaVersion.value = undefined;
    pendingPlan.value = null;
  } finally {
    busy.value = false;
  }
}

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (input) input.value = "";
  if (!file || busy.value) return;
  busy.value = true;
  notice.value = null;
  try {
    const rawText = await file.text();
    await importText(rawText);
  } catch {
    notice.value = { state: "error", key: "settingsTransferReadFailed" };
  } finally {
    busy.value = false;
  }
}

 defineExpose({ exportSettings, importText, confirmImport });
</script>

<template>
  <section v-if="settings" class="section" aria-labelledby="settings-transfer-title">
    <h2 id="settings-transfer-title" class="section-label">
      {{ t("settingsTransferTitle") }}
    </h2>
    <BlCard class="transfer-card">
      <p class="transfer-hint">
        {{ t("settingsTransferSecretNote") }}
      </p>
      <div class="transfer-actions">
        <BlButton variant="secondary" size="sm" :disabled="busy" @click="exportSettings">
          {{ t("settingsTransferExport") }}
        </BlButton>
        <BlButton variant="secondary" size="sm" :disabled="busy" @click="chooseFile">
          {{ t("settingsTransferImport") }}
        </BlButton>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          class="sr-only"
          :aria-label='t("settingsTransferImport")'
          @change="onFileSelected"
        >
      </div>
      <BlNotice
        v-if="notice"
        :state="notice.state"
        :message="noticeMessage"
      />
      <BlConfirmDialog
        v-model:open="confirmingImport"
        :title="t('settingsTransferImportConfirmTitle')"
        :description="t('settingsTransferImportConfirmDescription', { count: importFieldCount, p1: importFieldCount, p2: importFieldSummary })"
        :confirm-label="t(notice?.state === 'error' ? 'settingsRetry' : 'settingsTransferImportConfirmAction')"
        confirm-variant="primary"
        :cancel-label="t('commonCancel')"
        :busy="busy"
        :error="notice?.state === 'error' ? noticeMessage : undefined"
        :trigger="importTrigger"
        @confirm="confirmImport"
        @update:open="(open: boolean) => { confirmingImport = open; if (!open) { pendingImport = null; pendingProviders = []; pendingPlan = null; } }"
      >
        <div v-if="pendingPlan && (pendingPlan.providersToAdd.length || pendingPlan.providersSkipped.length || pendingPlan.skippedSites.length || pendingPlan.keptCurrentProvider)" class="transfer-preview">
          <div v-if="pendingPlan.providersToAdd.length" class="transfer-preview-group">
            <p class="transfer-preview-label">
              {{ t("settingsTransferImportServicesTitle", { count: pendingPlan.providersToAdd.length, p1: pendingPlan.providersToAdd.length }) }}
            </p>
            <ul class="transfer-preview-list">
              <li v-for="item in pendingPlan.providersToAdd" :key="item.id" class="transfer-preview-item">
                <span class="transfer-preview-name">{{ item.name || t("providerUnnamed") }}</span>
                <span class="transfer-preview-host">{{ serviceHost(item) }}</span>
                <span class="transfer-preview-model">{{ item.model }}</span>
                <BlTag v-if="item.pendingSecrets?.credential" variant="warning">{{ t("servicePendingApiKey") }}</BlTag>
                <BlTag v-if="item.pendingSecrets?.headers" variant="warning">{{ t("servicePendingHeaders") }}</BlTag>
                <BlTag v-if="!item.pendingSecrets?.credential && !item.pendingSecrets?.headers" variant="success">{{ t("serviceReadyNoKey") }}</BlTag>
              </li>
            </ul>
          </div>
          <p v-if="pendingPlan.providersSkipped.length" class="transfer-preview-meta">
            {{ t("settingsTransferImportSkippedServices", { count: pendingPlan.providersSkipped.length, p1: pendingPlan.providersSkipped.length, p2: skippedServiceNames }) }}
          </p>
          <p v-if="pendingPlan.keptCurrentProvider" class="transfer-preview-meta">
            {{ t("settingsTransferImportKeptCurrentProvider") }}
          </p>
          <p v-if="pendingPlan.skippedSites.length" class="transfer-preview-meta">
            {{ t("settingsTransferImportSkippedSites", { p1: pendingPlan.skippedSites.join(", ") }) }}
          </p>
        </div>
      </BlConfirmDialog>
    </BlCard>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.section-label {
  color: var(--bl2-subtle);
  font: var(--bl2-ref-meta-weight) var(--bl2-ref-meta-size) / var(--bl2-ref-meta-leading) var(--bl2-font-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

:lang(zh) .section-label,
:lang(ja) .section-label {
  letter-spacing: 0;
  text-transform: none;
}

.transfer-card :deep(.bl2-card-body) {
  gap: 14px;
  padding: 16px;
}

.transfer-hint {
  color: var(--bl2-muted);
  font-size: var(--bl2-ref-body-sm-size);
  line-height: var(--bl2-ref-body-sm-leading);
  overflow-wrap: anywhere;
}

.transfer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.transfer-preview {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--bl2-rule);
  border-radius: 10px;
  background-color: var(--bl2-surface-2);
}
.transfer-preview-group {
  display: grid;
  gap: 6px;
}
.transfer-preview-label {
  color: var(--bl2-fg);
  font-size: 12.5px;
  font-weight: 700;
}
.transfer-preview-list {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.transfer-preview-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
}
.transfer-preview-name {
  font-weight: 700;
}
.transfer-preview-host {
  color: var(--bl2-muted);
  font-family: var(--bl2-font-mono);
  font-size: 12px;
}
.transfer-preview-model {
  color: var(--bl2-muted);
  font-family: var(--bl2-font-mono);
  font-size: 12px;
}
.transfer-preview-meta {
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
