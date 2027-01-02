<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch, type ComponentPublicInstance } from "vue";
import { useTranslation } from "i18next-vue";
import type { Provider } from "../../../../extension/src/settingsTypes";
import type { ProviderHealthEntry } from "../../../../extension/src/providerHealth";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { useSettingsContext } from "../context";
import ServiceDialog from "./ServiceDialog.vue";
import ServiceEditView from "./ServiceEditView.vue";
import { providerEndpointLabel } from "./presets";
import { commitProviders, removeProvider, visibleProviders } from "./providerOps";

const { t } = useTranslation();
const settingsContext = useSettingsContext();
const { store } = settingsContext;
const emit = defineEmits<{ "update:editing": [value: boolean] }>();
const providers = computed(() => visibleProviders(store.providers.value));
const optimisticCurrentId = ref<string | null>(null);
const currentId = computed(() => {
  if (optimisticCurrentId.value && providers.value.some((item) => item.id === optimisticCurrentId.value)) {
    return optimisticCurrentId.value;
  }
  return store.settings.value?.aiProviderId ?? "";
});
const root = ref<HTMLElement>();
const editing = ref<Provider>();
const modelOnly = ref(false);
const fullEditor = computed(() => modelOnly.value ? undefined : editing.value);
const dialogOpen = ref(false);
const removing = ref<Provider>();
const busy = ref(false);
const writeFailed = ref(false);
const addButton = ref<ComponentPublicInstance>();
const removalTrigger = shallowRef<HTMLElement>();
const addTrigger = shallowRef<HTMLElement>();
const fallbackFocusTarget = computed<HTMLElement | undefined>(() =>
  (addButton.value?.$el as HTMLElement | undefined)
  ?? root.value?.querySelector<HTMLElement>("[data-service-add]")
  ?? undefined,
);
async function selectService(id: string): Promise<void> {
  if (id === currentId.value) return;
  optimisticCurrentId.value = id;
  try {
    await store.selectProvider(id);
  } finally {
    if (optimisticCurrentId.value === id) optimisticCurrentId.value = null;
  }
}
function requestRemoval(provider: Provider, event: MouseEvent): void {
  removalTrigger.value = event.currentTarget as HTMLElement;
  writeFailed.value = false;
  removing.value = provider;
}
function removalOpenChanged(value: boolean): void {
  if (!value) removing.value = undefined;
}
function nameOf(provider: Provider): string {
  return provider.name || t("providerUnnamed");
}
function healthOf(provider: Provider): ProviderHealthEntry | null {
  const entry = settingsContext.providerHealth?.value?.entries[provider.id];
  if (!entry || entry.status === "unknown" || entry.status === "healthy") return null;
  return entry;
}
/** 端点按模板默认地址补全；未知模板且空端点显示占位横线，不现编地址 */
function endpointOf(provider: Provider): string {
  return providerEndpointLabel(provider.endpoint, provider.templateId) || "—";
}
function openAdd(event?: Event | MouseEvent): void {
  const current = (event?.currentTarget ?? event?.target) as HTMLElement | undefined;
  addTrigger.value = current
    ?? (addButton.value?.$el as HTMLElement | undefined)
    ?? root.value?.querySelector<HTMLElement>("[data-service-add]")
    ?? undefined;
  dialogOpen.value = true;
}
function openEdit(provider: Provider, quick = false): void {
  removing.value = undefined;
  modelOnly.value = quick;
  editing.value = provider;
  if (!quick) emit("update:editing", true);
}
watch(
  [() => settingsContext.drawerAction?.value, providers, currentId, () => store.readState?.value],
  ([action, list, selected, readState]) => {
    if (action !== "change-model" || readState === "loading") return;
    settingsContext.consumeDrawerAction?.();
    if (editing.value || dialogOpen.value) return;
    const target = list.find((item) => item.id === selected) ?? list[0];
    if (target) openEdit(target, true);
    else openAdd();
  },
  { immediate: true },
);
/**
 * 归焦本组内的元素：store.reload() 会把整块分组替换成读取骨架再挂回来，
 * 旧实例的 refs 已失效，因此本地查不到时按文档查同一选择器。
 */
async function focusInGroup(selector: string): Promise<void> {
  await nextTick();
  const local = root.value?.querySelector<HTMLElement>(selector);
  (local ?? document.querySelector<HTMLElement>(selector))?.focus({ preventScroll: true });
}
async function exitEditor(saved = false): Promise<void> {
  const id = editing.value?.id;
  if (!id) return;
  const entry = modelOnly.value ? "data-service-model" : "data-service-edit";
  editing.value = undefined;
  if (!modelOnly.value) emit("update:editing", false);
  if (saved) await store.reload();
  await focusInGroup(`[${entry}=${JSON.stringify(id)}]`);
}
async function openChanged(value: boolean): Promise<void> {
  dialogOpen.value = value;
  if (!value) {
    await nextTick();
    const target = addTrigger.value;
    if (target && (target.isConnected ?? true)) {
      target.focus({ preventScroll: true });
    }
  }
}
function onCloseAutoFocus(event: Event): void {
  const target = addTrigger.value;
  if (target && (target.isConnected ?? true)) {
    event.preventDefault();
    target.focus({ preventScroll: true });
  }
}
async function saved(): Promise<void> {
  await store.reload();
}
async function remove(): Promise<void> {
  if (!removing.value || busy.value) return;
  busy.value = true;
  writeFailed.value = false;
  try {
    await commitProviders(removeProvider(removing.value.id));
    await store.reload();
    removing.value = undefined;
    // 删除成功后归焦添加入口：非空归焦标题栏按钮，删空后归焦空态主按钮
    await focusInGroup("[data-service-add]");
  } catch {
    writeFailed.value = true;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section ref="root" class="service-section" aria-labelledby="group-services-title">
    <div v-if="!fullEditor" class="service-heading">
      <h2 id="group-services-title" class="data-label">
        {{ t("groupServicesTitle") }}
      </h2>
      <BlButton
        v-if="providers.length"
        ref="addButton"
        variant="secondary"
        size="sm"
        data-service-add
        :disabled="dialogOpen"
        @click="openAdd"
      >
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M7 2.5v9M2.5 7h9" />
        </svg>
        {{ t("providerAdd") }}
      </BlButton>
    </div>
    <ServiceEditView
      v-if="editing"
      :key="editing.id"
      :provider="editing"
      :model-only="modelOnly"
      @cancel="exitEditor()"
      @saved="exitEditor(true)"
    />
    <template v-if="!fullEditor">
      <ul v-if="providers.length" class="bl2-card service-list" :aria-label="t('providerListAria')">
        <li v-for="provider in providers" :key="provider.id" class="service-row">
          <div class="service-identity">
            <div class="service-headline">
              <h3 class="service-name">{{ nameOf(provider) }}</h3>
              <BlTag v-if="provider.id === currentId" variant="success">{{ t("serviceCurrent") }}</BlTag>
              <BlTag v-if="provider.pendingSecrets?.credential" variant="warning">
                {{ t("servicePendingApiKey") }}
              </BlTag>
              <BlTag v-if="provider.pendingSecrets?.headers" variant="warning">
                {{ t("servicePendingHeaders") }}
              </BlTag>
              <BlTag v-if="healthOf(provider)?.status === 'blocked'" variant="error">
                {{ t("playbackStatusNeedsActionShortTitle", { defaultValue: "Action needed" }) }}
              </BlTag>
              <BlTag v-else-if="healthOf(provider)?.status === 'rate_limited'" variant="warning">
                {{ t("playbackStatusRateLimitShortTitle", { defaultValue: "AI service rate limit" }) }}
              </BlTag>
            </div>
            <p class="service-endpoint"><template v-if="provider.model">{{ provider.model }} · </template>{{ endpointOf(provider) }}</p>
          </div>
          <div class="service-actions">
            <BlButton
              v-if="provider.id !== currentId"
              variant="secondary"
              size="sm"
              @click="selectService(provider.id)"
            >
              {{ t("serviceUse") }}
            </BlButton>
            <BlButton variant="secondary" size="sm" :data-service-model="provider.id" @click="openEdit(provider, true)">
              {{ t("serviceChangeModel") }}
            </BlButton>
            <BlButton variant="secondary" size="sm" :data-service-edit="provider.id" @click="openEdit(provider)">
              {{ t("serviceEdit") }}
            </BlButton>
            <BlButton variant="danger-text" size="sm" @click="requestRemoval(provider, $event)">
              {{ t("serviceDelete") }}
            </BlButton>
          </div>
        </li>
      </ul>
      <BlCard v-else class="service-empty">
        <div class="service-empty-copy">
          <p class="service-empty-title">{{ t("serviceEmptyTitle") }}</p>
          <p class="service-empty-hint">{{ t("serviceEmptyHint") }}</p>
        </div>
        <BlButton variant="primary" size="sm" class="service-empty-action" data-service-add @click="openAdd">
          {{ t("providerAdd") }}
        </BlButton>
      </BlCard>
      <BlConfirmDialog
        :open="Boolean(removing)"
        :title="removing ? t('serviceDeleteTitle', { p1: nameOf(removing) }) : ''"
        :description="t('serviceDeleteConfirm')"
        :confirm-label="busy ? t('serviceDeleting') : writeFailed ? t('settingsRetry') : t('serviceDelete')"
        :cancel-label="t('commonCancel')"
        :busy="busy"
        :error="writeFailed ? t('serviceDeleteFailed') : undefined"
        :trigger="removalTrigger"
        :fallback-focus="fallbackFocusTarget"
        @confirm="remove"
        @update:open="removalOpenChanged"
      />
      <ServiceDialog
        v-if="dialogOpen"
        :open="dialogOpen"
        :first-service="providers.length === 0"
        :trigger="addTrigger"
        @close-auto-focus="onCloseAutoFocus"
        @update:open="openChanged"
        @saved="saved"
      />
    </template>
  </section>
</template>

<style scoped>
.service-section {
  container-type: inline-size;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.service-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.service-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.service-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  min-width: 0;
  padding: 14px 18px;
}
.service-row + .service-row {
  border-top: 1px solid var(--bl2-rule);
}
.service-identity {
  display: grid;
  flex: 1 1 min(100%, 13rem);
  gap: 3px;
  min-width: 0;
}
.service-headline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.service-name {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.service-endpoint {
  color: var(--bl2-muted);
  font: 400 12px / 1.45 var(--bl2-font-mono);
  overflow-wrap: anywhere;
}
.service-actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  max-inline-size: 100%;
  gap: 8px;
}
@container (max-width: 520px) {
  .service-row {
    padding: 12px 14px;
  }
}
/* 空列表仅保留卡片内的添加按钮。 */
.service-empty :deep(.bl2-card-body) {
  justify-items: start;
  gap: 10px;
  padding: 24px;
}
.service-empty-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.service-empty-title {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.4;
}
.service-empty-hint {
  color: var(--bl2-fg-2);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>
