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
  parseAndValidateSettingsImport,
  serializeNonSecretSettings,
  settingsExportFilename,
  type SettingsImportErrorCode,
} from "../../../../extension/src/settingsTransfer";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import type { ContentSettings } from "../../../../extension/src/settingsTypes";
import { useSettingsContext } from "../context";
import { downloadBlob, downloadJson, ExportError } from "../usage/exportAll";

interface TransferNotice {
  state: "success" | "warning" | "error";
  key: string;
  fallback?: string;
  detail?: string;
}

const { t } = useTranslation();
const { store } = useSettingsContext();
const settings = computed(() => store.settings.value);
const fileInput = shallowRef<HTMLInputElement>();
const busy = ref(false);
const notice = ref<TransferNotice | null>(null);
const confirmingImport = ref(false);
const importTrigger = shallowRef<HTMLElement>();
const pendingImport = shallowRef<Partial<ContentSettings> | null>(null);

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
  { id: "subtitles", key: "settingsTransferGroupSubtitles", fallback: "字幕与语言（{{p1}} 项）" },
  { id: "appearance", key: "settingsTransferGroupAppearance", fallback: "外观样式（{{p1}} 项）" },
  { id: "ai", key: "settingsTransferGroupAi", fallback: "AI 翻译偏好（{{p1}} 项）" },
  { id: "sitesCache", key: "settingsTransferGroupSitesCache", fallback: "站点与缓存（{{p1}} 项）" },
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
    .map((category) => t(category.key, { defaultValue: category.fallback, p1: counts[category.id] }))
    .join(" · ");
});

const noticeMessage = computed(() => {
  const current = notice.value;
  if (!current) return "";
  const base = current.fallback
    ? t(current.key, { defaultValue: current.fallback })
    : t(current.key);
  return current.detail ? `${base} (${current.detail})` : base;
});

const ERROR_KEYS: Readonly<Record<SettingsImportErrorCode, [string, string]>> = {
  invalid_json: ["settingsTransferErrJson", "文件不是有效的 JSON，未改动任何设置。"],
  invalid_structure: ["settingsTransferErrStructure", "文件格式不受支持，未改动任何设置。"],
  unsupported_version: ["settingsTransferErrVersion", "该备份文件的版本不受当前扩展支持，未改动任何设置。"],
  contains_secrets: ["settingsTransferErrSecrets", "备份文件包含服务或敏感配置，已拒绝导入且未改动任何设置。"],
  unknown_key: ["settingsTransferErrUnknownKey", "备份文件包含未知设置项，已拒绝导入且未改动任何设置。"],
  invalid_value: ["settingsTransferErrInvalidValue", "备份文件包含无效的设置值，已拒绝导入且未改动任何设置。"],
};

async function exportSettings(): Promise<void> {
  if (!settings.value || busy.value) return;
  busy.value = true;
  notice.value = null;
  try {
    const text = serializeNonSecretSettings(settings.value);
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
    notice.value = outcome === "handed_off"
      ? {
        state: "success",
        key: "settingsTransferExportHandedOff",
        fallback: "已交给 Bilayer 保存面板，不含 API 密钥与自定义请求头。",
      }
      : {
        state: "success",
        key: "settingsTransferExportDone",
        fallback: "已导出设置备份，不含 API 密钥、自定义请求头与服务列表。",
      };
  } catch {
    notice.value = {
      state: "error",
      key: "settingsTransferExportFailed",
      fallback: "导出设置失败，请重试。",
    };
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
    const [key, fallback] = ERROR_KEYS[parsed.errorCode];
    notice.value = {
      state: "error",
      key,
      fallback,
      detail: parsed.detail,
    };
    return;
  }
  pendingImport.value = parsed.settings;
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
    const result = await store.importSettings(pending);
    if (!result.ok && !("unconfirmed" in result)) {
      notice.value = {
        state: "error",
        key: "settingsTransferSaveFailed",
        fallback: "保存导入设置失败。本次导入未改动设置。",
      };
      return;
    }
    if (!result.ok) {
      notice.value = {
        state: "warning",
        key: "settingsTransferImportUnconfirmed",
        fallback: "无法确认导入结果。请重新打开设置，核对当前值后再决定是否重新导入。",
      };
    } else if ("verified" in result) {
      notice.value = {
        state: "success",
        key: "settingsTransferImportVerified",
        fallback: "已核对本地存储，备份中的设置与当前值一致。",
      };
    } else {
      notice.value = result.skippedProviderId
        ? {
          state: "success",
          key: "settingsTransferImportDoneSkippedProvider",
          fallback: "已导入非秘密设置。备份中选中的服务不在此设备上，已保留本机服务配置。",
        }
        : {
          state: "success",
          key: "settingsTransferImportDone",
          fallback: "已导入非秘密设置，本机服务、API 密钥与自定义请求头保持不变。",
        };
    }
    confirmingImport.value = false;
    pendingImport.value = null;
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
    notice.value = {
      state: "error",
      key: "settingsTransferReadFailed",
      fallback: "无法读取所选文件，未改动任何设置。",
    };
  } finally {
    busy.value = false;
  }
}

 defineExpose({ exportSettings, importText, confirmImport });
</script>

<template>
  <section v-if="settings" class="section" aria-labelledby="settings-transfer-title">
    <h2 id="settings-transfer-title" class="section-label">
      {{ t("settingsTransferTitle", { defaultValue: "备份设置" }) }}
    </h2>
    <BlCard class="transfer-card">
      <p class="transfer-hint">
        {{ t("settingsTransferSecretNote", {
          defaultValue: "包含外观、语言、站点偏好、AI 提示词与缓存策略；绝不导出 API 密钥、自定义请求头或服务列表，导入时也保持本机服务不变。",
        }) }}
      </p>
      <div class="transfer-actions">
        <BlButton variant="secondary" size="sm" :disabled="busy" @click="exportSettings">
          {{ t("settingsTransferExport", { defaultValue: "导出设置" }) }}
        </BlButton>
        <BlButton variant="secondary" size="sm" :disabled="busy" @click="chooseFile">
          {{ t("settingsTransferImport", { defaultValue: "导入设置" }) }}
        </BlButton>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          class="sr-only"
          :aria-label='t("settingsTransferImport", { defaultValue: "导入设置" })'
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
        :title="t('settingsTransferImportConfirmTitle', { defaultValue: '导入设置备份？' })"
        :description="t('settingsTransferImportConfirmDescription', { defaultValue: '将导入 {{p1}} 项非秘密设置（{{p2}}）。备份内容与字段值不会显示；本机服务、密钥和自定义请求头保持不变。', p1: importFieldCount, p2: importFieldSummary })"
        :confirm-label="t(notice?.state === 'error' ? 'settingsRetry' : 'settingsTransferImportConfirmAction', { defaultValue: notice?.state === 'error' ? '重试' : '导入设置' })"
        confirm-variant="primary"
        :cancel-label="t('commonCancel', { defaultValue: '取消' })"
        :busy="busy"
        :error="notice?.state === 'error' ? noticeMessage : undefined"
        :trigger="importTrigger"
        @confirm="confirmImport"
        @update:open="(open: boolean) => { confirmingImport = open; if (!open) pendingImport = null; }"
      />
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
