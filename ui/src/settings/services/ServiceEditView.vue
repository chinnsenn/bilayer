<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useTranslation } from "i18next-vue";
import type { Provider } from "../../../../extension/src/settingsTypes";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDialog from "@/components/soft/BlDialog.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import ServiceForm from "./ServiceForm.vue";
import { useServiceDialog } from "./serviceDialog";

const props = defineProps<{ provider: Provider; browser?: "safari" | "other"; modelOnly?: boolean }>();
const emit = defineEmits<{ cancel: []; saved: [] }>();
const { t } = useTranslation();
const browser = computed(() => props.browser
  ?? (/Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent) ? "safari" : "other"));
const state = useServiceDialog(() => browser.value);
const { busy, saving, tested, testing, saveError } = state;
const form = ref<InstanceType<typeof ServiceForm>>();
const editHeading = ref<HTMLHeadingElement>();
const providerName = computed(() => props.provider.name || t("providerUnnamed"));
const editTitle = computed(() => t("serviceDialogEditTitle", { p1: providerName.value }));
const pendingHint = computed(() => {
  const pending = props.provider.pendingSecrets;
  if (pending?.credential && pending?.headers) return t("servicePendingBothHint");
  if (pending?.credential) return t("servicePendingApiKeyHint");
  if (pending?.headers) return t("servicePendingHeadersHint");
  return "";
});
state.open(props.provider);
onMounted(() => {
  if (!props.modelOnly) editHeading.value?.focus();
});
onBeforeUnmount(state.close);

function cancel(): void {
  if (saving.value) return;
  state.close();
  emit("cancel");
}
function changeOpen(open: boolean): void {
  if (!open) cancel();
}
async function test(): Promise<void> {
  if (form.value?.validate()) await state.runTest();
}
async function save(): Promise<void> {
  if (!form.value?.validate()) return;
  if (!(await state.save(props.modelOnly))) return;
  state.close();
  emit("saved");
}
</script>

<template>
  <div v-if="!modelOnly" class="service-edit-shell">
    <div class="service-edit-bar">
      <BlButton
        variant="text"
        size="sm"
        :disabled="saving"
        @click="cancel"
      >
        ← {{ t("commonBack") }}
      </BlButton>
      <span class="service-edit-crumb">{{ providerName }}</span>
    </div>
    <BlCard class="service-edit-card">
      <h2 id="group-services-title" ref="editHeading" tabindex="-1" class="service-edit-title">
        {{ editTitle }}
      </h2>
      <BlNotice v-if="pendingHint" state="warning" :message="pendingHint" />
      <ServiceForm
        ref="form"
        :state="state"
        :browser="browser"
        @submit="save"
      />
      <div class="service-edit-footer" role="group" :aria-label="t('providerTest')" :aria-busy="testing || undefined" data-test-connection>
        <p v-if="!tested && !testing" class="service-edit-hint">{{ t("serviceTestHint") }}</p>
        <div class="service-edit-actions">
          <BlButton variant="secondary" :disabled="busy" :busy="testing" :aria-live="testing ? 'polite' : undefined" @click="test">
            {{ testing ? t("serviceTesting") : t("providerTest") }}
          </BlButton>
          <div class="service-edit-actions-right">
            <BlButton variant="secondary" :disabled="saving" @click="cancel">{{ t("commonCancel") }}</BlButton>
            <BlButton
              variant="primary"
              :disabled="!tested || busy"
              :busy="saving"
              @click="save"
            >
              {{ saving ? t("serviceSaving") : t("commonSave") }}
            </BlButton>
          </div>
        </div>
        <div v-if="saveError" class="service-save-error" role="alert">
          <span>{{ t(saveError) }}</span>
          <BlButton variant="text" size="sm" :disabled="busy" @click="save">{{ t("serviceRetrySave") }}</BlButton>
        </div>
      </div>
    </BlCard>
  </div>
  <BlDialog
    v-else
    :open="true"
    :title="t('serviceChangeModel')"
    :description="providerName"
    :close-label="t('commonClose')"
    class="service-model-dialog"
    @update:open="changeOpen"
  >
    <ServiceForm
      ref="form"
      :state="state"
      :browser="browser"
      :model-only="true"
      @submit="save"
    />
    <template #footer>
      <div class="service-edit-footer is-dialog-footer" role="group" :aria-label="t('providerTest')" :aria-busy="testing || undefined" data-test-connection>
        <p v-if="!tested && !testing" class="service-edit-hint">{{ t("serviceTestHint") }}</p>
        <div class="service-edit-actions">
          <BlButton variant="secondary" :disabled="busy" :busy="testing" :aria-live="testing ? 'polite' : undefined" @click="test">
            {{ testing ? t("serviceTesting") : t("providerTest") }}
          </BlButton>
          <div class="service-edit-actions-right">
            <BlButton variant="secondary" :disabled="saving" @click="cancel">{{ t("commonCancel") }}</BlButton>
            <BlButton
              variant="primary"
              :disabled="!tested || busy"
              :busy="saving"
              @click="save"
            >
              {{ saving ? t("serviceSaving") : t("commonSave") }}
            </BlButton>
          </div>
        </div>
        <div v-if="saveError" class="service-save-error" role="alert">
          <span>{{ t(saveError) }}</span>
          <BlButton variant="text" size="sm" :disabled="busy" @click="save">{{ t("serviceRetrySave") }}</BlButton>
        </div>
      </div>
    </template>
  </BlDialog>
</template>

<style scoped>
.service-edit-shell {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.service-edit-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.service-edit-crumb {
  color: var(--bl2-muted);
  font: 500 12px / 1.4 var(--bl2-font-mono);
  overflow-wrap: anywhere;
}
.service-edit-card :deep(.bl2-card-body) {
  gap: 14px;
  padding: 18px;
}
.service-edit-title {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -.01em;
  overflow-wrap: anywhere;
}
:lang(zh) .service-edit-title,
:lang(ja) .service-edit-title {
  letter-spacing: 0;
}
/* 完整编辑底栏吸底：测试结果或失败详情展开时保存主按钮始终停留在视口底部 */
.service-edit-footer {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: grid;
  gap: 10px;
  min-width: 0;
  margin: 4px -18px -18px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--bl2-rule);
  border-bottom-left-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  border-bottom-right-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  background-color: var(--bl2-surface);
  background-image: var(--bl2-dots), var(--bl2-surface-grad);
  background-size: 14px 14px, 100% 100%;
  box-shadow: 0 -8px 16px -14px color-mix(in srgb, var(--bl2-fg) 26%, transparent);
}
.service-edit-footer.is-dialog-footer {
  position: static;
  width: 100%;
  margin: 0;
  padding: 0;
  border-top: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
:global([data-bl2-part="dialog"].service-model-dialog) {
  width: min(520px, calc(100vw - 24px));
  max-width: 520px;
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 14px;
  overflow: hidden;
  box-sizing: border-box;
}
:global([data-bl2-part="dialog"].service-model-dialog .bl2-dialog-header) {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--bl2-rule);
}
:global([data-bl2-part="dialog"].service-model-dialog .bl2-dialog-body) {
  display: grid;
  align-content: start;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-inline: -6px;
  padding: 6px 6px 12px;
}
:global([data-bl2-part="dialog"].service-model-dialog .bl2-dialog-footer) {
  padding-top: 14px;
  border-top: 1px solid var(--bl2-rule);
}
.service-edit-hint {
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.service-edit-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.service-edit-actions-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-inline-start: auto;
}
.service-save-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--bl2-status-error-fg);
  border-radius: 10px;
  background-color: var(--bl2-status-error-soft);
  color: var(--bl2-status-error-fg);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
</style>
