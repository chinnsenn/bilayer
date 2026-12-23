<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlField from "@/components/soft/BlField.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlTag from "@/components/soft/BlTag.vue";
import ServiceHeaders from "./ServiceHeaders.vue";
import ServiceModelField from "./ServiceModelField.vue";
import ServiceTestResult from "./ServiceTestResult.vue";
import type { EndpointIssue } from "./endpoint";
import type { ServiceDraft, ServiceFormState } from "./serviceDialog";
import { isValidModel } from "./providerOps";
import { providerEndpointLabel } from "./presets";

const props = withDefaults(defineProps<{
  state: ServiceFormState;
  browser: "safari" | "other";
  modelOnly?: boolean;
  /** Test controls are owned by the edit footer when showTest is false. */
  showTest?: boolean;
  /** Step 3 of Add Service wizard renders only the compact summary and focused connection test view. */
  testOnly?: boolean;
}>(), { modelOnly: false, showTest: false, testOnly: false });
const emit = defineEmits<{ submit: []; test: [] }>();
const { t } = useTranslation();
const state = props.state;
const { draft, busy, errorKey, result, testing, tested } = state;
const form = ref<HTMLFormElement>();
const testSection = ref<HTMLElement>();
const discoveryEpoch = ref(0);
// 首次进入凭据步骤（步骤 2）不报错误：密钥与模型错误只在用户编辑、失焦离开或主动推进/测试之后出现
const touched = ref(state.step.value === 3);
function touch(): void {
  touched.value = true;
}
const isCustomTemplate = computed(() => draft.value.templateId === "custom");
const advancedOpen = ref(false);
// 自定义模板已把端点和模型提升到顶部主表单，详细区只放可选协议项，默认收起
const detailsOpen = ref(
  state.apiKindMismatch.value
  || (!isCustomTemplate.value && (state.endpoint.value === null || !isValidModel(draft.value.model))),
);
function setDetailsOpen(open: boolean): void {
  detailsOpen.value = open;
}
const restrictedDraft = computed(() => props.modelOnly && (state.endpoint.value === null || state.apiKindMismatch.value
  || state.credentialMissing.value || !state.headerValidation.value.ok || !state.parameterValidation.value.ok
  || state.safariUaRow.value !== -1));
// 仅统计名称与值均非空的有效请求头行，空白占位或半填行不计入徽章
const headerCount = computed(() => draft.value.headers.filter((header) => header.name.trim() !== "" && header.value.trim() !== "").length);
const parameterCount = computed(() => Object.values(draft.value.parameters).filter((value) => value.trim() !== "").length);
const apiKindOptions = computed(() => [
  { value: "chat_completions", label: t("providerApiKindChatCompletions") },
  { value: "responses", label: t("providerApiKindResponses") },
]);
const streamModeOptions = computed(() => [
  { value: "auto", label: t("providerStreamAuto") },
  { value: "always", label: t("providerStreamAlways") },
  { value: "never", label: t("providerStreamNever") },
]);
const ISSUE_KEYS: Readonly<Record<EndpointIssue, string>> = {
  invalid: "providerEndpointInvalid",
  credentials: "providerEndpointCredentials",
  query: "providerEndpointQuery",
  http: "providerEndpointHttp",
};
const endpointError = computed(() => state.endpointIssue.value ? t(ISSUE_KEYS[state.endpointIssue.value]) : "");
const endpointHint = computed(() => draft.value.templateId === "openai" && !draft.value.endpoint ? t("providerEndpointHint_openai") : undefined);
const endpointDisplay = computed(() => providerEndpointLabel(draft.value.endpoint, draft.value.templateId) || "—");
const presetSummary = computed(() => {
  if (isCustomTemplate.value || detailsOpen.value || state.endpoint.value === null || !isValidModel(draft.value.model)) return "";
  const endpoint = providerEndpointLabel(draft.value.endpoint, draft.value.templateId);
  return endpoint ? t("servicePresetSummary", { p1: endpoint, p2: draft.value.model }) : "";
});
// 计数用 i18next 复数键（_one/_other），中英各一支；中文不受单复数影响
const advancedLabel = computed(() => t("serviceAdvancedSummary", {
  p1: t("serviceAdvancedHeaders", { count: headerCount.value, p1: String(headerCount.value) }),
  p2: t("serviceAdvancedParameters", { count: parameterCount.value, p1: String(parameterCount.value) }),
}));
const testLabel = computed(() => {
  if (testing.value) return t("serviceTesting");
  return result.value && !result.value.passed ? t("settingsRetry") : t("providerTest");
});
function setApiKind(value: string): void {
  if (value === "chat_completions" || value === "responses") update("apiKind", value);
}
function setStreamMode(value: string): void {
  if (value === "auto" || value === "always" || value === "never") update("streamMode", value);
}
function update<K extends keyof ServiceDraft>(key: K, value: ServiceDraft[K]): void {
  touched.value = true;
  discoveryEpoch.value++;
  state.update(key, value);
}
// Firefox 需要在原生点击处理期间发起权限请求，成功校验路径保持同步。
function validate(requireModel = true): boolean {
  touched.value = true;
  const advancedValid = state.headerValidation.value.ok && state.parameterValidation.value.ok && state.safariUaRow.value === -1;
  const modelValid = !requireModel || isValidModel(draft.value.model);
  const detailsValid = state.endpoint.value !== null && !state.apiKindMismatch.value && !state.credentialMissing.value;
  if (advancedValid && detailsValid && modelValid) return true;
  if (!advancedValid) advancedOpen.value = true;
  if (state.apiKindMismatch.value || (!isCustomTemplate.value && (state.endpoint.value === null || !modelValid))) {
    detailsOpen.value = true;
  }
  void nextTick(() => {
    const invalid = form.value?.querySelector<HTMLElement>("[aria-invalid='true']");
    const add = form.value?.querySelector<HTMLElement>("[data-header-add]");
    (invalid ?? add)?.focus();
  });
  return false;
}
onMounted(() => {
  if (props.modelOnly) void nextTick(() => form.value?.querySelector<HTMLElement>("[id='service-model']")?.focus());
});
onBeforeUnmount(() => {
  discoveryEpoch.value++;
});
function focusName(): void {
  form.value?.querySelector<HTMLInputElement>("[data-service-name]")?.focus();
}
function focusTest(): void {
  const target = testSection.value;
  if (!target) return;
  const reduceMotion = target.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  target.scrollIntoView?.({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  target.focus({ preventScroll: true });
}
defineExpose({ validate, focusName, focusTest });
</script>

<template>
  <form
    ref="form"
    class="service-form"
    :class="{ 'model-only': modelOnly }"
    novalidate
    @submit.prevent="emit('submit')"
  >
    <div v-if="testOnly" class="bl2-well service-test-summary">
      <div class="service-test-summary-row">
        <div class="service-test-summary-copy">
          <div class="service-test-summary-head">
            <strong class="service-test-summary-name">{{ draft.name || t("providerUnnamed") }}</strong>
            <BlTag variant="mono">{{ draft.model || "—" }}</BlTag>
          </div>
          <span class="service-test-summary-endpoint">{{ endpointDisplay }}</span>
        </div>
      </div>
    </div>
    <fieldset v-else :disabled="busy" class="service-fields">
      <BlField v-if="!modelOnly" id="service-name" :label="t('providerName')">
        <template #default="{ control }">
          <BlInput
            v-bind="control"
            data-service-name
            :model-value="draft.name"
            autocomplete="off"
            @update:model-value="update('name', $event)"
          />
        </template>
      </BlField>
      <BlField
        v-if="!modelOnly && isCustomTemplate"
        id="service-endpoint"
        :label="t('providerEndpoint')"
        :hint="endpointHint"
        :error="endpointError || (state.apiKindMismatch.value ? t('providerApiKindMismatch') : undefined)"
      >
        <template #default="{ control }">
          <BlInput
            v-bind="control"
            class="service-mono-input"
            :model-value="draft.endpoint"
            type="url"
            autocomplete="url"
            @update:model-value="update('endpoint', $event)"
          />
        </template>
      </BlField>
      <BlField
        v-if="!modelOnly"
        id="service-credential"
        :label="t('providerNewDraftKey')"
        :hint="t('onboardingKeyHint')"
        :error="touched && state.credentialMissing.value ? t('serviceRequired') : undefined"
      >
        <template #default="{ control }">
          <BlInput
            v-bind="control"
            class="service-mono-input"
            type="password"
            autocomplete="new-password"
            :model-value="draft.credential"
            :show-label="t('providerKeyShow')"
            :hide-label="t('providerKeyHide')"
            @update:model-value="update('credential', $event)"
            @blur="touch"
          />
        </template>
      </BlField>
      <ServiceModelField
        v-if="!modelOnly && isCustomTemplate"
        :state="state"
        :touched="touched"
        :restricted-draft="restrictedDraft"
        :discovery-epoch="discoveryEpoch"
        :validate-for-discover="() => validate(false)"
        @update:model="update('model', $event)"
        @touch="touch"
      />
      <p v-if="!modelOnly && presetSummary" class="service-note service-preset-summary" data-preset-summary>{{ presetSummary }}</p>
      <BlCard v-if="!modelOnly" class="service-disclosure-card">
        <BlDisclosure :open="detailsOpen" :label="t('serviceDialogDetails')" @update:open="setDetailsOpen">
          <template #summary>
            <BlTag v-if="!isCustomTemplate && draft.model" variant="mono">{{ draft.model }}</BlTag>
          </template>
          <div class="service-details">
            <BlField
              v-if="!isCustomTemplate"
              id="service-endpoint"
              :label="t('providerEndpoint')"
              :hint="endpointHint"
              :error="endpointError || (state.apiKindMismatch.value ? t('providerApiKindMismatch') : undefined)"
            >
              <template #default="{ control }">
                <BlInput
                  v-bind="control"
                  class="service-mono-input"
                  :model-value="draft.endpoint"
                  type="url"
                  autocomplete="url"
                  @update:model-value="update('endpoint', $event)"
                />
              </template>
            </BlField>
            <BlField
              id="service-api-kind"
              :label="t('providerApiKind')"
              :hint="t(`providerApiKindHint_${draft.apiKind}`)"
            >
              <template #default="{ control }">
                <BlSelect
                  v-bind="control"
                  :model-value="draft.apiKind"
                  :options="apiKindOptions"
                  @update:model-value="setApiKind"
                />
              </template>
            </BlField>
            <BlField
              id="service-stream-mode"
              :label="t('providerStreamMode')"
              :hint="t('providerStreamModeHint')"
            >
              <template #default="{ control }">
                <BlSelect
                  v-bind="control"
                  :model-value="draft.streamMode"
                  :options="streamModeOptions"
                  @update:model-value="setStreamMode"
                />
              </template>
            </BlField>
            <ServiceModelField
              v-if="!isCustomTemplate"
              :state="state"
              :touched="touched"
              :restricted-draft="restrictedDraft"
              :discovery-epoch="discoveryEpoch"
              :validate-for-discover="() => validate(false)"
              @update:model="update('model', $event)"
              @touch="touch"
            />
          </div>
        </BlDisclosure>
      </BlCard>
      <div v-else class="service-details">
        <ServiceModelField
          :state="state"
          :touched="touched"
          :restricted-draft="restrictedDraft"
          :model-only="true"
          :discovery-epoch="discoveryEpoch"
          :validate-for-discover="() => validate(false)"
          @update:model="update('model', $event)"
          @touch="touch"
        />
      </div>
      <BlCard v-if="!modelOnly" class="service-disclosure-card">
        <BlDisclosure v-model:open="advancedOpen" :label="advancedLabel">
          <ServiceHeaders
            :headers="draft.headers"
            :parameters="draft.parameters"
            :header-validation="state.headerValidation.value"
            :parameter-validation="state.parameterValidation.value"
            :safari-ua-row="state.safariUaRow.value"
            :browser="browser"
            @headers="update('headers', $event)"
            @parameters="update('parameters', $event)"
          />
        </BlDisclosure>
      </BlCard>
    </fieldset>
    <BlNotice v-if="restrictedDraft" state="error" :message="t('serviceModelEditServiceFirst')" />
    <BlNotice v-else-if="errorKey" state="error" :message="t(errorKey)" />
    <div v-if="showTest" ref="testSection" class="service-test-block" role="group" tabindex="-1" :aria-label="t('providerTest')" data-test-connection>
      <div class="service-test-trigger">
        <BlButton
          type="button"
          variant="secondary"
          :disabled="busy"
          :busy="testing"
          :aria-live="testing ? 'polite' : undefined"
          @click="emit('test')"
        >
          {{ testLabel }}
        </BlButton>
        <p v-if="!tested && !testing" class="service-note">{{ t("serviceTestHint") }}</p>
      </div>
      <ServiceTestResult v-if="result" :result="result" />
    </div>
    <ServiceTestResult v-else-if="result" :result="result" />
  </form>
</template>

<style scoped>
.service-form {
  display: grid;
  gap: 14px;
  min-width: 0;
  margin: 0;
}
.service-fields {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.service-mono-input {
  font-family: var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}
.service-disclosure-card :deep(.bl2-disclosure-trigger) {
  min-height: 44px;
  padding: 12px 14px;
  font-size: 13px;
}
.service-disclosure-card :deep(.bl2-disclosure-body) {
  padding: 12px 14px 14px;
}
.service-details {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.service-note {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.service-preset-summary {
  margin-top: -2px;
  color: var(--bl2-subtle);
  font-family: var(--bl2-font-mono);
  font-size: 11.5px;
}
/* 第 3 步聚焦测试视图：精简只读摘要凹槽 + 连接测试区 */
.service-test-summary-row {
  padding: 12px 14px;
  background-color: color-mix(in srgb, var(--bl2-surface) 92%, transparent);
}
.service-test-summary-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.service-test-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.service-test-summary-name {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.service-test-summary-endpoint {
  color: var(--bl2-subtle);
  font: 400 11.5px / 1.4 var(--bl2-font-mono);
  overflow-wrap: anywhere;
}
.service-test-block {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.service-test-trigger {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
</style>
