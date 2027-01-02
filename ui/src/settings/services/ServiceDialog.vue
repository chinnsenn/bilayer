<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDialog from "@/components/soft/BlDialog.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { readStoredSettings, writeSettings } from "@/lib/storage";
import ServiceTemplatePicker from "./ServiceTemplatePicker.vue";
import ServiceForm from "./ServiceForm.vue";
import { useServiceDialog, type ServiceStep } from "./serviceDialog";

const props = defineProps<{
  open: boolean;
  browser?: "safari" | "other";
  trigger?: HTMLElement;
  firstService?: boolean;
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  closeAutoFocus: [event: Event];
  saved: [];
}>();
const { t } = useTranslation();
const browser = computed(() => props.browser
  ?? (/Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent) ? "safari" : "other"));
const state = useServiceDialog(() => browser.value);
const { step, busy, saving, tested, saveError } = state;
const saveLocally = ref(true);
const providerSaved = ref(false);
let cacheModeLoadSeq = 0;
const form = ref<InstanceType<typeof ServiceForm>>();
const stepName = computed(() => t(({
  1: "serviceStepTemplate",
  2: "serviceStepCredentials",
  3: "serviceStepTest",
})[step.value]));
watch(() => props.open, (open) => {
  const seq = ++cacheModeLoadSeq;
  providerSaved.value = false;
  if (open) {
    saveLocally.value = true;
    void readStoredSettings(["aiCacheMode"])
      .then((stored) => {
        if (seq !== cacheModeLoadSeq) return;
        saveLocally.value = stored.aiCacheMode !== "session";
      })
      .catch(() => undefined);
    state.open();
  } else state.close();
}, { immediate: true });
// 进入凭据步骤时归焦名称；进入测试步骤时聚焦连接测试区；打开第 1 步的初焦点交给 BlDialog 原语
watch(step, async (value) => {
  await nextTick();
  if (value === 2) form.value?.focusName();
  else if (value === 3) form.value?.focusTest();
});
onBeforeUnmount(state.close);

function close(): void {
  if (saving.value) return;
  state.close();
  emit("update:open", false);
}
function openChanged(value: boolean): void {
  if (!value) close();
}
function onCloseAutoFocus(event: Event): void {
  emit("closeAutoFocus", event);
  const target = props.trigger;
  if (target && (target.isConnected ?? true)) {
    event.preventDefault();
    target.focus({ preventScroll: true });
  }
}
function back(): void {
  if (step.value === 1) return;
  state.goTo((step.value - 1) as ServiceStep);
}
function next(): void {
  if (form.value?.validate()) state.goTo(3);
}
async function test(): Promise<void> {
  if (form.value?.validate()) await state.runTest();
}
async function complete(): Promise<void> {
  if (!form.value?.validate()) return;
  if (!tested.value) return;
  if (!providerSaved.value) {
    if (!(await state.save())) return;
    providerSaved.value = true;
  }
  if (props.firstService) {
    try {
      await writeSettings({ aiCacheMode: saveLocally.value ? "local" : "session" });
    } catch {
      saveError.value = "providerWriteFailed";
      return;
    }
  }
  close();
  emit("saved");
}
</script>

<template>
  <BlDialog
    :open="open"
    :title="t('serviceDialogAddTitle')"
    :description="t('serviceDialogDescription')"
    :close-label="t('commonClose')"
    class="service-dialog"
    @update:open="openChanged"
    @close-auto-focus="onCloseAutoFocus"
    @escape-key-down="busy && $event.preventDefault()"
    @pointer-down-outside="busy && $event.preventDefault()"
  >
    <div class="service-step">
      <BlTag variant="mono">{{ t("serviceStep", { p1: String(step) }) }}</BlTag>
      <span class="service-step-name">{{ stepName }}</span>
    </div>
    <ServiceTemplatePicker v-if="step === 1" class="service-step-body" :selected="state.draft.value.templateId" @select="state.pickTemplate" />
    <ServiceForm
      v-else
      ref="form"
      class="service-step-body"
      :state="state"
      :browser="browser"
      :show-test="step === 3"
      :test-only="step === 3"
      @test="test"
      @submit="step === 2 ? next() : complete()"
    />
    <BlCard v-if="step === 3 && firstService" class="service-local-cache-card">
      <BlSettingRow
        :label="t('serviceLocalCacheToggleTitle')"
        :hint="t('serviceLocalCacheToggleHint')"
      >
        <template #control>
          <BlSwitch
            :model-value="saveLocally"
            :disabled="busy"
            :aria-label="t('serviceLocalCacheToggleTitle')"
            @update:model-value="saveLocally = $event"
          />
        </template>
      </BlSettingRow>
    </BlCard>
    <template #footer>
      <div class="service-footer">
        <div class="service-actions" :class="{ 'has-back': step > 1 }">
          <BlButton v-if="step > 1" variant="secondary" :disabled="busy" @click="back">
            ← {{ t("commonBack") }}
          </BlButton>
          <div class="service-actions-right">
            <BlButton variant="secondary" :disabled="saving" @click="close">
              {{ t("commonCancel") }}
            </BlButton>
            <BlButton v-if="step === 2" variant="primary" :disabled="busy" @click="next">
              {{ t("serviceNext") }}
            </BlButton>
            <BlButton
              v-if="step === 3"
              variant="primary"
              :busy="saving"
              :disabled="!tested || busy"
              @click="complete"
            >
              {{ saving ? t("serviceSaving") : t("serviceFinish") }}
            </BlButton>
          </div>
        </div>
        <div v-if="saveError" class="service-save-error" role="alert">
          <span>{{ t(saveError) }}</span>
          <BlButton variant="text" size="sm" :disabled="busy" @click="complete">{{ t("serviceRetrySave") }}</BlButton>
        </div>
      </div>
    </template>
  </BlDialog>
</template>

<style scoped>
/* 页脚与页头固定在视口内、仅正文滚动：高优先级选择器覆盖通用对话框 overflow-y: auto，
   防止长步骤撑破视口或裁切底部操作栏；上下细线与滚动内阴影标示可滚动内容 */
:global([data-bl2-part="dialog"].service-dialog) {
  width: min(560px, calc(100vw - 24px));
  max-width: 560px;
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 14px;
  overflow: hidden;
  box-sizing: border-box;
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-header) {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--bl2-rule);
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-body) {
  display: grid;
  align-content: start;
  gap: 12px;
  min-height: clamp(0px, calc(100dvh - 260px), 300px);
  overflow-y: auto;
  overscroll-behavior: contain;
  /* 左右负外边距配等宽内边距保留焦点环与错误环不被裁切；底部留白避免末行贴底 */
  margin-inline: -6px;
  padding: 6px 6px 12px;
  transition: box-shadow var(--bl2-duration) var(--bl2-ease);
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-body[data-can-scroll-up="true"]) {
  box-shadow: inset 0 10px 10px -10px color-mix(in srgb, var(--bl2-fg) 22%, transparent);
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-body[data-can-scroll-down="true"]) {
  box-shadow: inset 0 -10px 10px -10px color-mix(in srgb, var(--bl2-fg) 22%, transparent);
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-body[data-can-scroll-up="true"][data-can-scroll-down="true"]) {
  box-shadow:
    inset 0 10px 10px -10px color-mix(in srgb, var(--bl2-fg) 22%, transparent),
    inset 0 -10px 10px -10px color-mix(in srgb, var(--bl2-fg) 22%, transparent);
}
:global([data-bl2-part="dialog"].service-dialog .bl2-dialog-footer) {
  padding-top: 14px;
  border-top: 1px solid var(--bl2-rule);
}
.service-step {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.service-step-name {
  color: var(--bl2-muted);
  font-size: 13px;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.service-local-cache-card :deep(.bl2-setting-row) {
  padding: 12px 14px;
}
.service-footer {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.service-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.service-actions.has-back {
  justify-content: space-between;
}
.service-actions-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-inline-start: auto;
}
/* 保存失败原位重试：语义错误提示面，错误说明与重试动作一行 */
.service-save-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--bl2-status-error-fg);
  border-radius: 10px;
  background-color: var(--bl2-status-error-soft);
  color: var(--bl2-status-error-fg);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.45;
}
@media (max-width: 519px) {
  .service-actions,
  .service-actions.has-back {
    justify-content: stretch;
  }
  .service-actions-right {
    margin-inline-start: 0;
  }
}
/* 步骤体挂载时短促淡入；2→3 复用同一表单实例，不重播 */
.service-step-body {
  animation: service-step-in 160ms var(--bl2-ease) both;
}

@keyframes service-step-in {
  from {
    opacity: 0;
    scale: .985;
  }

  to {
    opacity: 1;
    scale: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .service-step-body {
    animation: none;
  }
}
</style>
