<script setup lang="ts">
import { computed } from "vue";
import { useTranslation } from "i18next-vue";
import type { AiSource } from "../../../../extension/src/settingsTypes";
import { effectiveAiTarget } from "../../../../extension/src/subtitleSourcePolicy";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { useSettingsContext } from "../context";
import { languageLabelKey, targetLanguages } from "./languages";

const props = defineProps<{ embedded?: boolean }>();
const { t } = useTranslation();
const { store } = useSettingsContext();
const myLanguage = computed(() => store.settings.value?.myLanguage ?? "en");
const aiTarget = computed(() => store.settings.value?.aiTargetLanguage ?? "inherit");
const isOverridden = computed(() => aiTarget.value !== "inherit");
const languageName = (code: string) => t(languageLabelKey(code) ?? code, { defaultValue: code });
const myLanguageLabel = computed(() => languageName(myLanguage.value));
const effectiveTargetLabel = computed(() => languageName(effectiveAiTarget(myLanguage.value, aiTarget.value)));
const targetHint = computed(() =>
  isOverridden.value
    ? t("aiTargetLanguageHintOverride", { p1: effectiveTargetLabel.value })
    : t("aiTargetLanguageHintInherit", { p1: myLanguageLabel.value }),
);
const targetOptions = computed(() => [
  { value: "inherit", label: t("aiTargetLanguageInheritOption", { p1: myLanguageLabel.value }) },
  ...targetLanguages().map((code) => ({ value: code, label: languageName(code) })),
]);
const source = computed(() => store.settings.value?.aiSource ?? { kind: "first" as const });
const selected = computed(() => source.value.kind === "language" ? `language:${source.value.language}` : "first");
const options = computed(() => [
  { value: "first", label: t("aiSourceFirst") },
  ...targetLanguages().map((code) => ({
    value: `language:${code}`,
    label: t("aiSourcePrefer", { p1: languageName(code) }),
  })),
]);
const disclosureLabel = computed(() => `${t("aiSourceLabel")} · ${t("aiTargetLanguage")}`);
const sourceSummary = computed(() =>
  source.value.kind === "language" ? languageName(source.value.language) : t("aiSourceFirst"),
);
const summaryLabel = computed(() => `${effectiveTargetLabel.value} · ${sourceSummary.value}`);
const disclosureHint = computed(() => {
  if (!props.embedded) return t("aiInputSectionHint");
  const sourceText = source.value.kind === "language" ? t("aiSourcePrefer", { p1: sourceSummary.value }) : sourceSummary.value;
  const targetText = isOverridden.value
    ? effectiveTargetLabel.value
    : t("aiTargetLanguageInheritOption", { p1: myLanguageLabel.value });
  return `${sourceText} · ${targetText}`;
});

function chooseTarget(value: string): void {
  void store.apply({ aiTargetLanguage: value });
}

function choose(value: string): void {
  if (value === "first") {
    void store.apply({ aiSource: { kind: "first" } satisfies AiSource });
    return;
  }
  void store.apply({ aiSource: { kind: "language", language: value.slice("language:".length) } satisfies AiSource });
}
</script>

<template>
  <component :is="embedded ? 'div' : BlCard" v-if="store.settings.value" class="ai-source-card">
    <BlDisclosure class="ai-disclosure" :label="disclosureLabel" :hint="disclosureHint">
      <template v-if="!embedded" #summary>
        <BlTag :variant="isOverridden ? 'accent' : 'neutral'">{{ summaryLabel }}</BlTag>
      </template>
      <BlSettingRow :label="t('aiTargetLanguage')" :hint="targetHint">
        <template v-if="isOverridden" #badge>
          <BlTag variant="accent">{{ t("aiTargetLanguageBadge") }}</BlTag>
        </template>
        <template #control="{ describedBy }">
          <div class="ai-source-control">
            <BlSelect
              :model-value="aiTarget"
              :options="targetOptions"
              :aria-label="t('aiTargetLanguage')"
              :aria-describedby="describedBy"
              @update:model-value="chooseTarget"
            />
          </div>
        </template>
      </BlSettingRow>
      <BlSettingRow :label="t('aiSourceLabel')" :hint="t('aiSourceHint')">
        <template #control="{ describedBy }">
          <div class="ai-source-control">
            <BlSelect
              :model-value="selected"
              :options="options"
              :aria-label="t('aiSourceLabel')"
              :aria-describedby="describedBy"
              @update:model-value="choose"
            />
          </div>
        </template>
      </BlSettingRow>
    </BlDisclosure>
  </component>
</template>

<style scoped>
.ai-source-card :deep(.bl2-disclosure-body) {
  padding-block: 4px 8px;
}
.ai-source-control {
  width: 260px;
  max-width: 100%;
}
.ai-source-control :deep([data-bl2-part="select"]) {
  width: 100%;
}
</style>
