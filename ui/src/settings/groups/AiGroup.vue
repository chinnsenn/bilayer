<!--
[INPUT]: 共享 AI 设置、服务、缓存和抽屉外观上下文。
[OUTPUT]: AI 默认偏好、术语表库与完整作品编辑子页面，以及折叠的上下文/风格设置。
[POS]: 设置页和抽屉共用的 AI 分组组合边界。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, ref } from "vue";
import GroupHeader from "../GroupHeader.vue";
import { useTranslation } from "i18next-vue";
import BlCard from "@/components/soft/BlCard.vue";
import AiInputSection from "../ai/AiInputSection.vue";
import AiGlossarySection from "../ai/AiGlossarySection.vue";
import AiGlossaryPage from "../ai/AiGlossaryPage.vue";
import AiScheduleSection from "../ai/AiScheduleSection.vue";
import AiStyleSection from "../ai/AiStyleSection.vue";
import { isFollowingDefault } from "../ai/styleGuide";
import CacheSettings from "../cache/CacheSettings.vue";
import { useCacheStats } from "../cache/useCacheStats";
import DailyUsageSummary from "../usage/DailyUsageSummary.vue";
import ServiceSettings from "../services/ServiceSettings.vue";
import { useSettingsContext } from "../context";
import { providerCostInfo } from "../services/presets";
import { selectedProvider } from "../services/providerOps";

const { t } = useTranslation();
const { store, drawerAppearance, glossaryPage } = useSettingsContext();
const settings = computed(() => store.settings.value);
const cache = useCacheStats(() => settings.value?.aiCacheMode ?? "session");
const provider = computed(() => selectedProvider(store.providers.value, settings.value?.aiProviderId ?? ""));
const cost = computed(() => providerCostInfo(provider.value));
const editingService = ref(false);
const billingText = computed(() => t({
  none: "aiCostNoService",
  local: "aiCostLocal",
  provider: "aiCostProvider",
}[cost.value.kind]));
const schedulingHint = computed(() => {
  const count = settings.value?.aiContextCount ?? 0;
  return [
    t(count === 1 ? "aiContextSummaryOne" : "aiContextSummary", { p1: String(count) }),
    t((settings.value?.aiWaitForFirstSubtitle ?? true) ? "aiWaitSummaryOn" : "aiWaitSummaryOff"),
    t(isFollowingDefault(settings.value?.aiStyleGuide ?? "") ? "aiStyleSummaryDefault" : "presetCustom"),
  ].join(" · ");
});
</script>

<template>
  <AiGlossaryPage v-if="glossaryPage" />
  <section v-else class="ai-group" :class="{ 'ai-group-drawer': drawerAppearance }" :aria-labelledby="editingService ? 'group-services-title' : 'group-ai-title'">
    <GroupHeader
      v-if="!editingService"
      id="group-ai-title"
      :title="t('groupAiTitle')"
      :lead="t('aiPageIntro')"
    />
    <AiGlossarySection v-if="!editingService" />
    <ServiceSettings @update:editing="editingService = $event" />
    <template v-if="!editingService">
      <DailyUsageSummary />
      <CacheSettings :cache="cache" />
      <section class="ai-defaults" aria-labelledby="ai-defaults-title">
        <h2 id="ai-defaults-title" class="data-label">{{ t('aiSharedDefaults') }}</h2>
        <BlCard class="ai-defaults-card">
          <AiInputSection embedded />
          <AiStyleSection
            class="ai-scheduling"
            embedded
            :label="`${t('aiSchedulingAdvanced')} · ${t('sectionAiPrompt')}`"
            :hint="schedulingHint"
          >
            <AiScheduleSection embedded />
          </AiStyleSection>
        </BlCard>
      </section>
      <div class="billing-note" data-state="empty">
        <div class="billing-copy">
          <p class="billing-title">{{ t("aiCostTitle") }}</p>
          <p class="billing-hint">{{ billingText }}</p>
        </div>
        <a
          class="billing-link"
          :href="cost.pricingUrl"
          target="_blank"
          rel="noopener noreferrer"
          referrerpolicy="no-referrer"
        >{{ t("aiCostPricing") }}<span aria-hidden="true"> ↗</span></a>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ai-group {
  display: grid;
  gap: 22px;
  min-width: 0;
}
.ai-group > :deep(.group-head) { margin-bottom: 0; }
.ai-group-drawer { gap: 16px; }
.ai-defaults {
  display: grid;
  gap: 8px;
  min-width: 0;
  container-type: inline-size;
}
.ai-defaults-card :deep(.bl2-card-body) {
  gap: 0;
  padding: 0;
}
.ai-scheduling {
  border-top: 1px solid var(--bl2-rule);
}
.ai-defaults-card :deep(.bl2-disclosure-trigger) {
  gap: 8px 14px;
  padding: 14px 18px;
}
.ai-defaults-card :deep(.bl2-disclosure-hint) {
  font-size: 12.5px;
  font-weight: 400;
}
.ai-defaults-card :deep(.bl2-disclosure-body) {
  border-top: 1px solid var(--bl2-rule);
  padding: 4px 18px 12px;
}
@container (max-width: 520px) {
  .ai-defaults-card :deep(.bl2-disclosure-trigger) {
    padding: 12px 14px;
  }
  .ai-defaults-card :deep(.bl2-disclosure-body) {
    padding-inline: 14px;
  }
}
/* 计费说明：平铺虚线提示面（对齐 .bl2-notice[data-state="empty"]），左说明右珊瑚文字动作 */
.billing-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  min-width: 0;
  padding: 11px 14px;
  border: 1px dashed var(--bl2-rule-2);
  border-radius: 10px;
  background-color: var(--bl2-surface);
  color: var(--bl2-muted);
}
.billing-copy {
  display: grid;
  flex: 1 1 220px;
  gap: 2px;
  min-width: 0;
}
.billing-title {
  color: var(--bl2-fg);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
}
.billing-hint {
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.billing-link {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 7px;
  color: var(--bl2-action-fg);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color var(--bl2-duration) var(--bl2-ease);
}
@media (hover: hover) and (pointer: fine) {
  .billing-link:hover {
    background-color: color-mix(in srgb, var(--bl2-ref-coral) 10%, transparent);
  }
}
</style>
