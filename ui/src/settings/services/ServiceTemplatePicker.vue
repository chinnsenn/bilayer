<script setup lang="ts">
// [INPUT]: 依赖内置服务预设、端点标签和 BlButton。
// [OUTPUT]: 展示可选服务并发出 select 事件。
// [POS]: 添加服务时的模板选择视图。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import { providerEndpointLabel, templateList, type TemplateEntry } from "./presets";
defineProps<{ selected?: string }>();
const emit = defineEmits<{ select: [entry: TemplateEntry] }>();
const { t } = useTranslation();
const templates = templateList(t);
</script>

<template>
  <ul class="service-templates" :aria-label="t('providerPresetAria')">
    <li v-for="entry in templates" :key="entry.id" :class="{ 'is-custom': entry.isCustom }">
      <BlButton
        variant="secondary"
        class="service-template bl2-choice-card"
        :class="{ 'is-selected': entry.id === selected, 'is-custom': entry.isCustom }"
        :aria-current="entry.id === selected ? 'true' : undefined"
        @click="emit('select', entry)"
      >
        <span class="bl2-choice-dot service-template-dot" aria-hidden="true" />
        <span class="service-template-copy">
          <strong class="service-template-label">{{ entry.label }}</strong>
          <span class="service-template-endpoint" aria-hidden="true">
            {{ entry.isCustom ? t("serviceTemplateCustomHint") : providerEndpointLabel(entry.endpoint, entry.id) }}
          </span>
        </span>
      </BlButton>
    </li>
  </ul>
</template>

<style scoped>
.service-templates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.service-templates > li.is-custom {
  grid-column: 1 / -1;
}
.service-template {
  width: 100%;
  padding: 0;
}
.service-template :deep(.bl2-button-face) {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  justify-content: start;
  gap: 10px;
  min-height: 54px;
  padding: 10px 12px;
  border-radius: 10px;
  background-color: var(--bl2-surface);
  background-image: var(--bl2-surface-grad);
  text-align: start;
}
.service-template-dot {
  flex-shrink: 0;
}
.service-template.is-selected .service-template-dot {
  border-color: var(--bl2-focus);
  background: var(--bl2-focus);
  box-shadow: inset 0 0 0 3px var(--bl2-surface);
}
.service-template-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.service-template-label {
  color: var(--bl2-fg);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.service-template-endpoint {
  color: var(--bl2-subtle);
  font: 400 11px / 1.35 var(--bl2-font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.service-template.is-custom .service-template-endpoint {
  color: var(--bl2-muted);
  font-family: inherit;
  font-size: 12px;
  white-space: normal;
}
@media (max-width: 519px) {
  .service-templates {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
