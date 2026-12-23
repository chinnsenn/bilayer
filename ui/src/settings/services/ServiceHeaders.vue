<script setup lang="ts">
import { nextTick, ref } from "vue";
import { useTranslation } from "i18next-vue";
import { HEADER_LIMITS, type HeaderValidation, type ModelParameterValidation } from "../../../../extension/src/providerHeaders";
import type { ProviderHeader } from "../../../../extension/src/settingsTypes";
import BlButton from "@/components/soft/BlButton.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlField from "@/components/soft/BlField.vue";
import type { ParameterInputs } from "./serviceDialog";

const props = defineProps<{
  headers: ProviderHeader[];
  parameters: ParameterInputs;
  headerValidation: HeaderValidation;
  parameterValidation: ModelParameterValidation;
  safariUaRow: number;
  browser: "safari" | "other";
}>();
const emit = defineEmits<{
  headers: [value: ProviderHeader[]];
  parameters: [value: ParameterInputs];
}>();
const { t } = useTranslation();
const root = ref<HTMLElement>();
const parameterFields = ["temperature", "top_p", "max_tokens"] as const;
const rowKeys = ref(props.headers.map((_row, index) => index));
let nextRowKey = props.headers.length;

function headerError(index: number): string {
  if (props.safariUaRow === index) return t("serviceSafariUserAgentUnsupported");
  if (props.headerValidation.ok) return "";
  const error = props.headerValidation.errors.find((item) => item.row === index);
  return error ? t(`serviceHeaderError_${error.reason}`) : "";
}
function headerFieldInvalid(index: number, field: "name" | "value"): boolean {
  if (props.safariUaRow === index) return field === "name";
  if (props.headerValidation.ok) return false;
  return props.headerValidation.errors.some((error) => {
    const valueError = error.reason === "invalid_value" || error.reason === "value_too_long";
    return error.row === index && field === (valueError ? "value" : "name");
  });
}
function parameterError(field: keyof ParameterInputs): string {
  if (props.parameterValidation.ok) return "";
  return props.parameterValidation.errors.some((error) => error.field === field)
    ? t("serviceParameterInvalid") : "";
}
function listError(): boolean {
  return !props.headerValidation.ok && props.headerValidation.errors.some((error) => error.row === null);
}
function setHeader(index: number, key: "name" | "value", value: string): void {
  emit("headers", props.headers.map((row, current) => current === index ? { ...row, [key]: value } : row));
}
function focusName(index: number): void {
  root.value?.querySelectorAll<HTMLInputElement>("[data-header-name]")[index]?.focus();
}
async function addHeader(): Promise<void> {
  const index = props.headers.length;
  rowKeys.value.push(nextRowKey++);
  emit("headers", [...props.headers, { name: "", value: "" }]);
  await nextTick();
  focusName(index);
}
async function removeHeader(index: number): Promise<void> {
  const next = props.headers.filter((_row, current) => current !== index);
  rowKeys.value.splice(index, 1);
  emit("headers", next);
  await nextTick();
  if (index < next.length) focusName(index);
  else root.value?.querySelector<HTMLButtonElement>("[data-header-add]")?.focus();
}
function updateParameter(field: keyof ParameterInputs, event: Event): void {
  const input = event.target as HTMLInputElement;
  emit("parameters", { ...props.parameters, [field]: input.value });
}
</script>

<template>
  <div ref="root" class="service-advanced">
    <section class="service-advanced-section" aria-labelledby="service-headers-title">
      <div class="service-advanced-head">
        <h3 id="service-headers-title" class="service-advanced-title">{{ t("serviceHeadersTitle") }}</h3>
        <p class="service-advanced-hint">{{ t("serviceHeadersSecretNote") }}</p>
      </div>
      <BlNotice
        v-if="browser === 'safari'"
        state="warning"
        :message="t('serviceSafariUserAgentUnsupported')"
      />
      <div v-for="(header, index) in headers" :key="rowKeys[index]" class="service-header-row">
        <BlField
          :id="`service-header-name-${index}`"
          :label="t('serviceHeaderName')"
          :error="headerFieldInvalid(index, 'name') ? headerError(index) : undefined"
        >
          <template #default="{ control }">
            <BlInput
              v-bind="control"
              class="service-mono-input"
              data-header-name
              :model-value="header.name"
              autocomplete="off"
              @update:model-value="setHeader(index, 'name', $event)"
            />
          </template>
        </BlField>
        <BlField
          :id="`service-header-value-${index}`"
          :label="t('serviceHeaderValue')"
          :error="headerFieldInvalid(index, 'value') ? headerError(index) : undefined"
        >
          <template #default="{ control }">
            <BlInput
              v-bind="control"
              class="service-mono-input"
              type="password"
              autocomplete="new-password"
              :model-value="header.value"
              :show-label="t('serviceHeaderShow')"
              :hide-label="t('serviceHeaderHide')"
              :show-aria-label="`${t('serviceHeaderShow')} ${index + 1}`"
              :hide-aria-label="`${t('serviceHeaderHide')} ${index + 1}`"
              @update:model-value="setHeader(index, 'value', $event)"
            />
          </template>
        </BlField>
        <BlButton
          type="button"
          variant="danger-text"
          size="sm"
          class="service-header-remove"
          :aria-label="t('serviceHeaderRemove')"
          @click="removeHeader(index)"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </BlButton>
      </div>
      <BlNotice v-if="listError()" state="error" :message="t('serviceHeadersLimitError')" />
      <div class="service-header-add-row">
        <BlButton
          type="button"
          variant="secondary"
          size="sm"
          data-header-add
          :disabled="headers.length >= HEADER_LIMITS.rows"
          @click="addHeader"
        >
          {{ t("serviceHeaderAdd") }}
        </BlButton>
      </div>
      <p v-if="headers.length >= HEADER_LIMITS.rows" class="service-header-limit">
        {{ t("serviceHeaderLimitHint", { p1: String(HEADER_LIMITS.rows) }) }}
      </p>
    </section>
    <section class="service-advanced-section service-parameters-section" aria-labelledby="service-parameters-title">
      <h3 id="service-parameters-title" class="service-advanced-title">{{ t("serviceParametersTitle") }}</h3>
      <div class="service-parameters">
        <BlField
          v-for="field in parameterFields"
          :id="`service-parameter-${field}`"
          :key="field"
          :label="field"
          :hint="t(`serviceParameterRange_${field}`)"
          :error="parameterError(field)"
        >
          <template #default="{ control }">
            <BlInput
              v-bind="control"
              class="service-mono-input"
              type="number"
              :min="field === 'temperature' ? 0 : field === 'max_tokens' ? 1 : undefined"
              :max="field === 'temperature' ? 2 : field === 'top_p' ? 1 : undefined"
              :step="field === 'max_tokens' ? 1 : 'any'"
              inputmode="decimal"
              :model-value="parameters[field]"
              @input="updateParameter(field, $event)"
            />
          </template>
        </BlField>
      </div>
      <p class="service-header-limit">{{ t('serviceParametersHint') }}</p>
    </section>
  </div>
</template>

<style scoped>
.service-advanced {
  display: grid;
  gap: 12px;
  container-type: inline-size;
}
.service-advanced-section {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.service-parameters-section {
  padding-top: 12px;
  border-top: 1px solid var(--bl2-rule);
}
.service-advanced-head {
  display: grid;
  gap: 2px;
}
.service-advanced-title {
  margin: 0;
  color: var(--bl2-fg);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
}
.service-advanced-hint {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.service-advanced :deep(.bl2-field-label) {
  font-size: 12px;
}
.service-advanced :deep(.bl2-field-hint) {
  font-size: 11.5px;
}
.service-mono-input {
  font-family: var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}
/* 名称 / 值 / 移除三列：值列更宽，让值输入框至少与名称输入框等宽；显隐按钮不参与挤压输入框 */
.service-header-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2.2fr) auto;
  align-items: start;
  gap: 6px;
}
.service-header-row :deep([data-bl2-part="input-wrap"]) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 6px;
}
.service-header-row :deep(.bl2-button-face) {
  padding-inline: 8px;
  white-space: nowrap;
}
.service-header-row > .service-header-remove {
  margin-top: 18px;
  min-width: 44px;
  min-height: 44px;
}
.service-header-remove :deep(.bl2-button-face) {
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--bl2-status-error-fg) 48%, var(--bl2-rule-2));
  background-color: color-mix(in srgb, var(--bl2-status-error-soft) 65%, var(--bl2-surface));
  color: var(--bl2-status-error-fg);
}
@media (hover: hover) and (pointer: fine) {
  .service-header-remove:hover :deep(.bl2-button-face) {
    border-color: var(--bl2-status-error-fg);
    background-color: var(--bl2-status-error-soft);
  }
}
.service-header-add-row {
  display: flex;
  justify-content: flex-start;
}
/* 模型参数：宽对话框一行三列，窄容器单列；提示随字段留在各列下 */
.service-parameters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.service-header-limit {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
}
[role="alert"] {
  color: var(--bl2-status-error-fg);
  font-size: 12.5px;
}
@container (max-width: 460px) {
  .service-header-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .service-header-row > .service-header-remove {
    margin-top: 0;
    justify-self: start;
  }
  .service-parameters {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
