<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { useTranslation } from "i18next-vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { useSettingsContext } from "../context";
import { countMax } from "./counts";

defineProps<{ embedded?: boolean }>();
const { t } = useTranslation();
const { store } = useSettingsContext();
const ready = computed(() => store.settings.value !== null);
const contextDraft = shallowRef<{ count: number; saving: boolean }>();
const contextCount = computed(() => contextDraft.value?.count ?? store.settings.value?.aiContextCount ?? 0);
const waiting = computed(() => store.settings.value?.aiWaitForFirstSubtitle ?? true);
const summaryLabel = computed(() =>
  `${t("aiContextCount")} ${contextCount.value} · ${t(waiting.value ? "subtitlesSiteSwitchOn" : "subtitlesSiteSwitchOff")}`,
);

function previewContextCount(count: number): void {
  if (contextDraft.value?.count !== count) contextDraft.value = { count, saving: false };
}

async function saveContextCount(count: number): Promise<void> {
  const draft = { count, saving: true };
  contextDraft.value = draft;
  try {
    await store.apply({ aiContextCount: count });
  } finally {
    if (contextDraft.value === draft) contextDraft.value = undefined;
  }
}

function discardContextPreview(): void {
  if (!contextDraft.value?.saving) contextDraft.value = undefined;
}
</script>

<template>
  <component :is="embedded ? 'div' : BlCard" v-if="ready" class="ai-schedule-card">
    <component
      :is="embedded ? 'div' : BlDisclosure"
      v-bind="embedded ? {} : { class: 'ai-disclosure', label: t('aiSchedulingAdvanced'), hint: t('aiSchedulingHint') }"
    >
      <template v-if="!embedded" #summary>
        <BlTag variant="mono">{{ summaryLabel }}</BlTag>
      </template>
      <BlSettingRow
        :label="t('aiContextCount')"
        @pointerup="discardContextPreview"
        @pointercancel="discardContextPreview"
      >
        <template #control="{ describedBy }">
          <BlSlider
            :model-value="contextCount"
            :min="0"
            :max="countMax()"
            :step="1"
            :aria-label="t('aiContextCount')"
            :aria-describedby="describedBy"
            @update:model-value="previewContextCount"
            @value-commit="saveContextCount"
          />
        </template>
      </BlSettingRow>
      <BlSettingRow :label="t('aiWaitForFirstSubtitle')" :hint="t('aiWaitForFirstSubtitleHint')">
        <template #control="{ describedBy }">
          <BlSwitch
            :model-value="waiting"
            :aria-label="t('aiWaitForFirstSubtitle')"
            :aria-describedby="describedBy"
            @update:model-value="store.apply({ aiWaitForFirstSubtitle: $event })"
          />
        </template>
      </BlSettingRow>
    </component>
  </component>
</template>

<style scoped>
.ai-schedule-card :deep(.bl2-disclosure-body) {
  padding-block: 4px 8px;
}
</style>
