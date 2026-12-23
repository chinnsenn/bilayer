<!--
[INPUT]: Glossary row copy already computed by Panel (label, short title, visible detail, warning state).
[OUTPUT]: One player-menu row: label on the left, work pill on the right, an optional single status line below.
[POS]: player-menu/ 的术语表入口行；Panel 在设置列表里或窄密度顶部各渲染一处，从不同时出现。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { ref } from "vue";
import { useTranslation } from "i18next-vue";
import BlTooltip from "../components/soft/BlTooltip.vue";
defineProps<{ title: string; accessibleName: string; detail: string; warning: boolean; expanded: boolean; compact: boolean; controls?: string }>();
const emit = defineEmits<{ toggle: [] }>();
const { t } = useTranslation();
const button = ref<HTMLButtonElement | null>(null);
defineExpose({ focus: (options?: FocusOptions) => button.value?.focus(options) });
</script>
<template>
  <BlTooltip :text="accessibleName" :disabled="!compact">
    <template #trigger>
      <button
        ref="button"
        type="button"
        class="bl2-quick-row bl2-quick-action glossary-trigger"
        data-fid="glossary"
        :aria-label="accessibleName"
        :aria-expanded="expanded"
        :aria-controls="controls"
        @click="emit('toggle')"
      >
        <span class="bl2-quick-label">{{ t("playerMenuGlossary") }}</span>
        <span class="bl2-quick-pill glossary-status-copy"><span class="glossary-status-title" :class="{ 'is-truncated': compact }" dir="auto">{{ title }}</span><b aria-hidden="true">›</b></span>
        <span v-if="detail" class="glossary-status-detail" :class="{ 'is-warning': warning }">{{ detail }}</span>
      </button>
    </template>
  </BlTooltip>
</template>
