<!--
[INPUT]: Service draft, model catalog and shared settings components.
[OUTPUT]: Manual model ID input, discovery action and searchable model picker.
[POS]: Edits the model explicitly and surfaces catalog evidence alongside it.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlField from "@/components/soft/BlField.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import FailureLog from "../FailureLog.vue";
import { filterModels } from "./diagnostics";
import { isKeylessEndpoint } from "./presets";
import { isValidModel } from "./providerOps";
import type { ServiceFormState } from "./serviceDialog";

const props = withDefaults(defineProps<{
  state: ServiceFormState;
  touched: boolean;
  modelRequired?: boolean;
  restrictedDraft?: boolean;
  modelOnly?: boolean;
  discoveryEpoch: number;
  validateForDiscover: () => boolean;
}>(), { restrictedDraft: false, modelOnly: false });

const emit = defineEmits<{
  "update:model": [value: string];
  touch: [];
}>();

const { t } = useTranslation();
const { draft, busy, discovery, endpoint, credentialMissing, catalogMissingSavedModel } = props.state;
const modelError = computed(() => {
  if (draft.value.model === "") return props.modelRequired ? t("providerModelRequired") : undefined;
  return props.touched && !isValidModel(draft.value.model) ? t("providerModelInvalid") : undefined;
});
const root = ref<HTMLElement>();
const modelCombobox = ref<HTMLElement>();
const models = discovery.models;
const MODEL_PAGE_SIZE = 100;
const visibleLimit = ref(MODEL_PAGE_SIZE);
const modelMenuOpen = ref(false);
const modelSearch = ref("");
const activeModelIndex = ref(-1);
let discoveryActionId = 0;
let discoveryAction: Promise<void> | null = null;
const filteredModels = computed(() => filterModels(models.value, modelSearch.value, visibleLimit.value));
const modelCountLabel = computed(() => filteredModels.value.total === models.value.length
  ? String(models.value.length)
  : `${filteredModels.value.total} / ${models.value.length}`);

watch(() => props.discoveryEpoch, () => {
  discoveryActionId++;
  discoveryAction = null;
}, { flush: "sync" });

watch(models, (list) => {
  if (list.length === 0) {
    modelMenuOpen.value = false;
    modelSearch.value = "";
    activeModelIndex.value = -1;
  }
});

function syncActiveModelIndex(): void {
  const list = filteredModels.value.shown;
  if (list.length === 0) {
    activeModelIndex.value = -1;
    return;
  }
  const current = list.indexOf(draft.value.model);
  activeModelIndex.value = current;
}

async function scrollActiveModelIntoView(): Promise<void> {
  await nextTick();
  if (activeModelIndex.value < 0) return;
  const option = root.value?.querySelector<HTMLElement>(`[id='service-model-option-${activeModelIndex.value}']`);
  option?.scrollIntoView?.({ block: "nearest" });
}

async function focusModelSearch(scrollPopover = false): Promise<void> {
  await nextTick();
  const searchInput = root.value?.querySelector<HTMLElement>("[id='service-model-search']");
  searchInput?.focus({ preventScroll: scrollPopover });
  if (scrollPopover) {
    const popover = modelCombobox.value?.querySelector<HTMLElement>("[data-model-popover]");
    const reduceMotion = popover?.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    popover?.scrollIntoView?.({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }
  void scrollActiveModelIntoView();
}

function openModelMenu(scrollPopover = false): void {
  if (models.value.length === 0) return;
  modelSearch.value = "";
  visibleLimit.value = MODEL_PAGE_SIZE;
  modelMenuOpen.value = true;
  syncActiveModelIndex();
  void focusModelSearch(scrollPopover);
}

function closeModelMenu(): void {
  modelMenuOpen.value = false;
  modelSearch.value = "";
  activeModelIndex.value = -1;
}

function dismissModelMenu(): void {
  closeModelMenu();
  void nextTick(() => {
    const input = root.value?.querySelector<HTMLElement>("[id='service-model']");
    (input ?? root.value?.querySelector<HTMLElement>("[data-model-toggle]"))?.focus({ preventScroll: true });
  });
}

function dismissModelMenuOutside(event: PointerEvent | FocusEvent): void {
  const target = event.type === "focusout" ? (event as FocusEvent).relatedTarget : event.target;
  if (modelMenuOpen.value && target instanceof Node && !modelCombobox.value?.contains(target)) closeModelMenu();
}

function toggleModelMenu(): void {
  if (models.value.length === 0 || busy.value || discovery.fetching.value) return;
  if (modelMenuOpen.value) closeModelMenu();
  else openModelMenu(true);
}

function onModelSearchInput(value: string): void {
  modelSearch.value = value;
  visibleLimit.value = MODEL_PAGE_SIZE;
  syncActiveModelIndex();
  void scrollActiveModelIntoView();
}

function selectModel(model: string): void {
  emit("update:model", model);
  dismissModelMenu();
}

function onModelKeydown(event: KeyboardEvent): void {
  if (models.value.length === 0 || discovery.fetching.value) return;
  if (event.key === "ArrowDown") {
    event.preventDefault?.();
    if (!modelMenuOpen.value) {
      openModelMenu(true);
      return;
    }
    const count = filteredModels.value.shown.length;
    if (count > 0) {
      activeModelIndex.value = (activeModelIndex.value + 1) % count;
      void scrollActiveModelIntoView();
    }
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault?.();
    if (!modelMenuOpen.value) {
      openModelMenu(true);
      return;
    }
    const count = filteredModels.value.shown.length;
    if (count > 0) {
      activeModelIndex.value = activeModelIndex.value <= 0 ? count - 1 : activeModelIndex.value - 1;
      void scrollActiveModelIntoView();
    }
    return;
  }
  if (event.key === "Enter" && modelMenuOpen.value) {
    event.preventDefault?.();
    const chosen = filteredModels.value.shown[activeModelIndex.value];
    if (chosen !== undefined) selectModel(chosen);
    else dismissModelMenu();
    return;
  }
  if (event.key === "Escape" && modelMenuOpen.value) {
    event.preventDefault?.();
    event.stopPropagation?.();
    dismissModelMenu();
  }
}

function discover(): Promise<void> {
  if (discoveryAction) return discoveryAction;
  if (busy.value || discovery.fetching.value || !props.validateForDiscover()) return Promise.resolve();
  const actionId = ++discoveryActionId;
  const pending = (async (): Promise<void> => {
    try {
      const succeeded = await props.state.discover();
      if (actionId !== discoveryActionId) return;
      if (succeeded && models.value.length > 0) {
        openModelMenu(true);
      } else {
        closeModelMenu();
      }
    } finally {
      if (actionId === discoveryActionId) discoveryAction = null;
    }
  })();
  discoveryAction = pending;
  return pending;
}

onMounted(() => {
  root.value?.ownerDocument?.addEventListener("pointerdown", dismissModelMenuOutside, true);
});

onBeforeUnmount(() => {
  root.value?.ownerDocument?.removeEventListener("pointerdown", dismissModelMenuOutside, true);
  discoveryActionId++;
  discoveryAction = null;
});
</script>

<template>
  <div ref="root" class="service-model-section" :class="{ 'is-model-only': modelOnly }">
    <BlField
      id="service-model"
      :label="t('providerModel')"
      :error="modelError"
    >
      <template #default="{ control }">
        <div class="service-model-row">
          <div
            ref="modelCombobox"
            class="service-model-combobox"
            :class="{ 'has-models': models.length > 0 }"
            @focusout="dismissModelMenuOutside"
          >
            <BlInput
              v-bind="control"
              class="service-mono-input"
              :model-value="draft.model"
              @update:model-value="emit('update:model', $event)"
              @blur="emit('touch')"
            />
            <button
              v-if="models.length"
              type="button"
              class="service-model-toggle"
              data-model-toggle
              :aria-busy="discovery.fetching.value ? 'true' : undefined"
              :disabled="busy || discovery.fetching.value"
              :data-state="modelMenuOpen ? 'open' : 'closed'"
              :aria-label="t('providerModelBrowse')"
              :aria-expanded="modelMenuOpen"
              @pointerdown.prevent
              @mousedown.prevent
              @click="toggleModelMenu"
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>
            <div
              v-if="models.length && modelMenuOpen"
              data-model-popover
              class="service-model-popover"
            >
              <div class="service-model-popover-head">
                <span>{{ t("providerModelListAria") }}</span>
                <span data-model-count class="service-model-count">{{ modelCountLabel }}</span>
              </div>
              <BlInput
                id="service-model-search"
                class="service-mono-input"
                :aria-label="t('providerModelFilterAria')"
                :placeholder="t('providerModelFilterAria')"
                role="combobox"
                aria-autocomplete="list"
                :aria-expanded="modelMenuOpen"
                :aria-controls="filteredModels.shown.length ? 'service-model-listbox' : undefined"
                :aria-activedescendant="activeModelIndex >= 0 ? `service-model-option-${activeModelIndex}` : undefined"
                :model-value="modelSearch"
                @update:model-value="onModelSearchInput"
                @keydown="onModelKeydown"
              />
              <ul
                v-if="filteredModels.shown.length"
                id="service-model-listbox"
                role="listbox"
                class="service-models"
                :aria-label="t('providerModelListAria')"
              >
                <li v-for="(model, index) in filteredModels.shown" :key="model" role="none">
                  <button
                    :id="`service-model-option-${index}`"
                    type="button"
                    role="option"
                    tabindex="-1"
                    class="service-model-option"
                    :aria-selected="draft.model === model"
                    :data-highlighted="activeModelIndex === index || undefined"
                    :data-selected="draft.model === model || undefined"
                    @pointerdown.prevent
                    @mousedown.prevent
                    @mouseenter="activeModelIndex = index"
                    @click="selectModel(model)"
                  >
                    <span class="service-model-option-label">{{ model }}</span>
                    <svg
                      v-if="draft.model === model"
                      class="service-model-option-check"
                      viewBox="0 0 16 16"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.75"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M13.25 4.75 6 12 2.75 8.75" />
                    </svg>
                  </button>
                </li>
              </ul>
              <p v-else class="service-model-empty">
                {{ t("providerModelNoMatch") }}
              </p>
              <BlButton
                v-if="filteredModels.shown.length < filteredModels.total"
                type="button"
                variant="text"
                size="sm"
                @click="visibleLimit += MODEL_PAGE_SIZE"
              >
                {{ t("providerModelsShowMore") }}
              </BlButton>
            </div>
          </div>
          <BlButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="restrictedDraft || undefined"
            :aria-busy="discovery.fetching.value ? 'true' : undefined"
            :aria-disabled="busy || discovery.fetching.value ? 'true' : undefined"
            @click="discover"
          >
            {{ discovery.fetching.value ? t("providerFetchingShort") : t("providerModelFetch") }}
          </BlButton>
        </div>
      </template>
    </BlField>
    <template v-if="discovery.failureKey.value">
      <BlNotice state="error" :message="t(discovery.failureKey.value)">
        <template #action>
          <BlButton
            type="button"
            variant="text"
            size="sm"
            :aria-busy="discovery.fetching.value ? 'true' : undefined"
            :aria-disabled="busy || discovery.fetching.value ? 'true' : undefined"
            @click="discover"
          >
            {{ t("settingsRetry") }}
          </BlButton>
        </template>
      </BlNotice>
      <p class="service-note">{{ t("providerModelManualHint") }}</p>
      <FailureLog
        v-if="discovery.failureTrace.value"
        :trace="discovery.failureTrace.value"
      />
    </template>
    <p v-else-if="discovery.fetching.value" class="service-note" role="status" aria-live="polite">
      {{ t("providerModelsRefreshing") }}
    </p>
    <p v-else-if="discovery.completed.value && discovery.partial.value" class="service-note" role="status">
      {{ t("providerModelsPartial") }}
    </p>
    <p v-else-if="discovery.completed.value && models.length === 0" class="service-note" role="status">
      {{ t(isKeylessEndpoint(endpoint ?? "") ? "providerModelsEmptyOllama" : "providerModelsEmpty") }}
    </p>
    <p v-else-if="!discovery.completed.value" class="service-note">
      {{ t(credentialMissing ? "providerModelsNeedCredential" : "providerModelsNotFetched") }}
    </p>
    <BlNotice v-if="catalogMissingSavedModel" state="warning" :message="t('providerModelMissingFromCatalog')" />
  </div>
</template>

<style scoped>
.service-model-section {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.service-mono-input {
  font-family: var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}
.service-model-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}
.service-model-combobox {
  position: relative;
  min-width: 0;
}
.service-model-combobox.has-models :deep([data-bl2-part="input"]) {
  padding-inline-end: 36px;
}
.service-model-toggle {
  position: absolute;
  inset-block: 4px;
  inset-inline-end: 2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--bl2-ref-radius-sm);
  background: transparent;
  color: var(--bl2-muted);
  cursor: pointer;
}
.service-model-toggle:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.service-model-toggle svg {
  transition: transform var(--bl2-duration);
}
.service-model-toggle[data-state="open"] svg {
  transform: rotate(180deg);
}
.service-model-popover {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline: 0;
  z-index: 20;
  display: grid;
  gap: 5px;
  padding: 6px;
  border: 1px solid var(--bl2-rule-2);
  border-radius: 11px;
  background-color: var(--bl2-surface);
  background-image: var(--bl2-dots), var(--bl2-surface-grad);
  background-size: 14px 14px, 100% 100%;
  color: var(--bl2-fg);
  box-shadow: var(--bl2-float-shadow);
}
.is-model-only .service-model-popover {
  position: static;
  margin-top: var(--bl2-ref-space-xs);
  box-shadow: none;
}
.service-model-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--bl2-rule);
  color: var(--bl2-muted);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.3;
}
.service-model-count {
  font-family: var(--bl2-font-mono);
  font-weight: 500;
}
.service-models {
  display: grid;
  gap: 2px;
  max-height: 220px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.service-model-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 33px;
  padding: 6px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--bl2-fg);
  font-family: var(--bl2-font-mono);
  font-size: 12.5px;
  line-height: 1.4;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.service-model-option[data-selected] {
  font-weight: 700;
  background: var(--bl2-inset);
}
.service-model-option[data-highlighted] {
  background: var(--bl2-action);
  color: var(--bl2-action-on);
}
.service-model-option-label {
  min-width: 0;
  flex: 1;
}
.service-model-option-check {
  flex-shrink: 0;
}
.service-model-empty {
  margin: 0;
  padding: 8px;
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
@media (hover: hover) and (pointer: fine) {
  .service-model-toggle:not(:disabled):hover {
    color: var(--bl2-action-fg);
  }
}
.service-note {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
@media (max-width: 519px) {
  .service-model-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
