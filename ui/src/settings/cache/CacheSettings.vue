<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import { useSettingsContext } from "../context";
import { cacheDefaults, cacheNumberUpdate, cacheRanges, type CacheLimitKey } from "./cacheModel";
import type { CacheStatsController } from "./useCacheStats";

const props = defineProps<{ cache: CacheStatsController }>();
const { t, i18next } = useTranslation();
const { store } = useSettingsContext();
const settings = computed(() => store.settings.value);
const mode = computed(() => (settings.value?.aiCacheMode === "local" ? "local" : "session"));
const ranges = cacheRanges();
const defaults = cacheDefaults();
const limitsOpen = ref(false);
const modes = computed(() => [
  { value: "session", label: t("aiCacheModeSession", { defaultValue: "当前会话" }) },
  { value: "local", label: t("aiCacheModeLocal", { defaultValue: "保存在本机" }) },
]);
const storageHint = computed(() => {
  const modeHint = mode.value === "local"
    ? t("cacheLocalHint", { defaultValue: "本地缓存可跨视频和浏览器会话复用。" })
    : t("cacheSessionHint", { defaultValue: "会话缓存只留在扩展后台内存；关闭标签页不会清除，扩展后台重启后需要重新翻译。" });
  const policyHint = t("cachePolicyHelper", { defaultValue: "缓存优先：已有译文会自动复用，不会重复调用 AI。" });
  return `${modeHint} ${policyHint}`;
});
const limitFields = [
  { key: "aiCacheRetentionDays", id: "cache-retention", label: "aiCacheRetention", unit: null },
  { key: "aiCacheMaxMiB", id: "cache-max", label: "cacheCapacity", unit: "MiB" },
] as const;
const locale = computed(() => i18next.language.replace("_", "-"));
const limitsSummary = computed(() => {
  const retention = settings.value?.aiCacheRetentionDays ?? defaults.aiCacheRetentionDays;
  const capacity = settings.value?.aiCacheMaxMiB ?? defaults.aiCacheMaxMiB;
  const unlimited = t("cacheLimitUnlimited", { defaultValue: "Unlimited" });
  const days = new Intl.NumberFormat(locale.value, { style: "unit", unit: "day", unitDisplay: "long" });
  return `${retention ? days.format(retention) : unlimited} · ${capacity ? `${capacity.toLocaleString(locale.value)} MiB` : unlimited}`;
});
function setMode(value: string): void {
  void store.apply({ aiCacheMode: value === "local" ? "local" : "session" });
}
/** 失焦提交：越界夹取、空值回默认；回写输入框，避免显示值与已存值不一致 */
const limitFeedback = ref("");
async function commitLimit(key: CacheLimitKey, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const raw = input.value.trim();
  const parsed = Number(raw);
  const update = cacheNumberUpdate(key, input.value);
  const wasAdjusted = input.validity.badInput || (raw !== "" && (!Number.isInteger(parsed) || parsed < 0 || parsed > ranges[key]));
  input.value = String(update[key]);
  limitFeedback.value = wasAdjusted
    ? t("cacheLimitAdjusted", {
      defaultValue: "Value adjusted to {{p1}} {{p2}}.",
      p1: String(update[key]),
      p2: key === "aiCacheMaxMiB" ? "MiB" : t("cacheDaysUnit", { defaultValue: "days" }),
    })
    : "";
  await store.apply(update);
}

/** 占用：读到才显示数字，读取中与失败各自成文。 */
const usage = computed(() => props.cache.stats.value);
const formattedBytes = computed(() => {
  const bytes = usage.value?.bytes;
  if (bytes === undefined) return null;
  const unit = bytes >= 1_048_576 ? "MiB" : bytes >= 1_024 ? "KiB" : "B";
  const divisor = unit === "MiB" ? 1_048_576 : unit === "KiB" ? 1_024 : 1;
  const unitKey = unit === "MiB" ? "cacheMebibytesUnit" : unit === "KiB" ? "cacheKibibytesUnit" : "cacheBytesUnit";
  const fallback = unit === "MiB" ? "mebibytes" : unit === "KiB" ? "kibibytes" : "bytes";
  return {
    value: (bytes / divisor).toLocaleString(locale.value, {
      maximumFractionDigits: divisor === 1 ? 0 : 1,
    }),
    unit,
    accessibleUnit: t(unitKey, { defaultValue: fallback }),
  };
});
const usageLoading = computed(() => !usage.value && !props.cache.error.value);
const cacheEmpty = computed(() => usage.value !== null
  && usage.value.bytes === 0 && usage.value.subtitleCount === 0 && usage.value.episodeCount === 0);
const clearDisabled = computed(() => props.cache.busy.value || cacheEmpty.value);
const capacityReached = computed(() => {
  const maxMiB = settings.value?.aiCacheMaxMiB ?? defaults.aiCacheMaxMiB;
  const bytes = usage.value?.bytes;
  return mode.value === "local" && maxMiB > 0 && bytes !== undefined && bytes >= maxMiB * 1_048_576;
});
const unknownText = computed(() => t("aiCacheStorageError", {
  defaultValue: "未知——无法读取统计信息：{{p1}}",
  p1: props.cache.error.value,
}));

watch(mode, () => { limitsOpen.value = false; limitFeedback.value = ""; });

const confirming = ref(false);
const clearTrigger = shallowRef<HTMLElement>();
const statusNoticeEl = ref<HTMLElement | null>(null);
/** 失败原因如实给出错误码；成功状态单独展示，绝不把失败画成已清除 */
const statusText = computed(() => {
  const status = props.cache.status.value;
  if (!status) return "";
  return status.ok
    ? t("aiCacheCleared", { defaultValue: "缓存已清除。" })
    : t("aiCacheOperationError", { defaultValue: "操作失败，没有清除任何内容：{{p1}}", p1: String(status.code ?? "") });
});
watch(statusText, async (value) => {
  if (!value || confirming.value) return;
  await nextTick();
  const reduceMotion = statusNoticeEl.value?.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  statusNoticeEl.value?.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest" });
});

function requestClear(event: MouseEvent): void {
  clearTrigger.value = event.currentTarget as HTMLElement;
  props.cache.status.value = null;
  confirming.value = true;
}
async function confirmClear(): Promise<void> {
  await props.cache.clearAll();
  if (props.cache.status.value?.ok) confirming.value = false;
}
</script>

<template>
  <section v-if="settings" class="cache-section" aria-labelledby="cache-settings-title">
    <h2 id="cache-settings-title" class="data-label">{{ t('groupCacheTitle', { defaultValue: 'Translation cache' }) }}</h2>
    <BlCard class="cache-card">
      <BlSettingRow
        :label='t("aiCacheMode", { defaultValue: "存储方式" })'
        :hint="storageHint"
      >
        <template #control>
          <BlSegmented
            :model-value="mode"
            :options="modes"
            :aria-label='t("aiCacheMode", { defaultValue: "存储方式" })'
            @update:model-value="setMode"
          />
        </template>
      </BlSettingRow>

      <div class="bl2-setting-row" data-bl2-part="setting-row">
        <div class="bl2-row-copy">
          <span class="bl2-row-title">
            <span class="bl2-row-label">{{ t('cacheUsageTitle', { defaultValue: 'Stored translations' }) }}</span>
          </span>
          <p v-if="usage && formattedBytes" class="cache-usage-line">
            <span class="cache-size">
              <strong aria-hidden="true">{{ formattedBytes.value }} {{ formattedBytes.unit }}</strong>
              <span class="sr-only">{{ formattedBytes.value }} {{ formattedBytes.accessibleUnit }}</span>
            </span> ·
            {{ usage.episodeCount.toLocaleString(locale) }} {{ t("cacheVideosUnit", { defaultValue: "部视频" }) }} ·
            {{ usage.subtitleCount.toLocaleString(locale) }} {{ t("cacheSubtitlesUnit", { defaultValue: "条字幕" }) }}
          </p>
          <p v-else-if="usageLoading" class="bl2-row-hint" aria-busy="true">
            {{ t("cacheUsageLoading", { defaultValue: "正在读取缓存占用" }) }}
          </p>
          <p v-else-if="!usage" class="bl2-row-hint cache-read-error">{{ unknownText }}</p>
          <p v-if="capacityReached" class="bl2-row-hint cache-cap-warn" role="status">
            {{ t("cacheCapacityReached", { defaultValue: "Cache is at its configured limit; older entries may be removed to make room." }) }}
          </p>
        </div>
        <div class="bl2-row-control">
          <BlButton
            variant="secondary"
            size="sm"
            :disabled="props.cache.busy.value"
            :aria-label='t("cacheUsageRefresh", { defaultValue: "重新读取缓存占用" })'
            @click="props.cache.refresh()"
          >
            {{ t("diagnosticsRefresh", { defaultValue: "刷新" }) }}
          </BlButton>
          <BlButton
            variant="danger-text"
            size="sm"
            :disabled="clearDisabled"
            @click="requestClear"
          >
            {{ t("aiCacheClearAll", { defaultValue: "清除全部缓存" }) }}
          </BlButton>
        </div>
      </div>

      <template v-if="mode === 'local'">
        <BlSettingRow :label="t('cacheLimitsTitle', { defaultValue: 'Retention and capacity' })" :hint="limitsSummary">
          <template #control>
            <BlButton
              variant="text"
              size="sm"
              :aria-expanded="limitsOpen"
              aria-controls="cache-limit-fields"
              @click="limitsOpen = !limitsOpen"
            >
              {{ limitsOpen ? t('diagnosticsCollapseValue') : t('cacheLimitsAdjust', { defaultValue: 'Adjust' }) }}
            </BlButton>
          </template>
        </BlSettingRow>
        <div id="cache-limit-fields" v-show="limitsOpen" class="cache-limit-fields">
          <template v-if="limitsOpen">
            <div v-for="field in limitFields" :key="field.key" class="bl2-setting-row" data-bl2-part="setting-row">
              <div class="bl2-row-copy">
                <span :id="`${field.id}-title`" class="bl2-row-label">{{ t(field.label) }}</span>
              </div>
              <div class="bl2-row-control">
                <label class="cache-number-field">
                  <BlInput
                    class="cache-number-input"
                    type="number"
                    inputmode="numeric"
                    min="0"
                    step="1"
                    :max="ranges[field.key]"
                    :model-value="String(settings[field.key] ?? defaults[field.key])"
                    :aria-labelledby="`${field.id}-title`"
                    aria-describedby="cache-unlimited-hint"
                    @change="commitLimit(field.key, $event)"
                  />
                  <span class="cache-number-unit" aria-hidden="true">{{ field.unit ?? t('cacheDaysUnit') }}</span>
                </label>
              </div>
            </div>
            <p id="cache-unlimited-hint" class="cache-row-note">{{ t('cacheLimitHelp') }}</p>
            <p v-if="limitFeedback" class="cache-row-note" role="status">{{ limitFeedback }}</p>
          </template>
        </div>
      </template>

      <BlConfirmDialog
        v-model:open="confirming"
        :title="t('cacheClearTitle')"
        :description='t("cacheClearConfirmBody", { defaultValue: "这会影响所有视频，翻译服务和诊断保持不变。" })'
        :confirm-label='t("commonClearAll", { defaultValue: "全部清除" })'
        :cancel-label='t("commonCancel", { defaultValue: "取消" })'
        :busy-label='t("commonClearing", { defaultValue: "正在清除……" })'
        :busy="props.cache.busy.value"
        :error="props.cache.status.value?.ok === false ? statusText : undefined"
        :trigger="clearTrigger"
        @confirm="confirmClear"
      />
      <div v-if="statusText && !confirming" ref="statusNoticeEl" class="cache-notice">
        <BlNotice
          :state="props.cache.status.value?.ok ? 'success' : 'error'"
          :message="statusText"
        />
      </div>
    </BlCard>
  </section>
</template>

<style scoped>
.cache-section {
  display: grid;
  gap: 8px;
  min-width: 0;
  container-type: inline-size;
}
.cache-card :deep(.bl2-setting-row),
.cache-notice {
  padding: 14px 18px;
}
.cache-card :deep(.bl2-row-hint) {
  font-size: 12.5px;
}
.cache-limit-fields {
  border-top: 1px solid var(--bl2-rule);
  background: color-mix(in srgb, var(--bl2-inset) 32%, transparent);
}
.cache-number-field {
  display: inline-grid;
  grid-template-columns: minmax(0, 104px) 40px;
  align-items: center;
  gap: 8px;
  max-width: 100%;
}
.cache-number-unit,
.cache-row-note {
  color: var(--bl2-muted);
  font-size: 12.5px;
}
.cache-row-note {
  margin: 0;
  padding: 0 18px 12px;
}
.cache-usage-line {
  color: var(--bl2-muted);
  font: 400 12px / 1.45 var(--bl2-font-mono);
  overflow-wrap: anywhere;
}
.cache-size strong {
  font-weight: inherit;
}
.cache-read-error {
  color: var(--bl2-status-error-fg);
}
.cache-cap-warn {
  color: var(--bl2-status-warning-fg);
}
.cache-notice {
  border-top: 1px solid var(--bl2-rule);
}
@container (max-width: 520px) {
  .cache-card :deep(.bl2-setting-row),
  .cache-notice {
    padding: 12px 14px;
  }
  .cache-row-note {
    padding-inline: 14px;
  }
}
</style>
