<script setup lang="ts">
// [INPUT]: 依赖当前语言、导航文案与官网语言选项。
// [OUTPUT]: 提供页头的语言下拉菜单，机器翻译的语言单独成组并注明。
// [POS]: 官网唯一的语言切换控件，选择结果由 App.vue 保存。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed } from "vue";
import {
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectLabel,
  SelectRoot,
  SelectTrigger,
  SelectViewport,
} from "reka-ui";
import { Check, ChevronDown, Languages } from "@lucide/vue";
import type { Locale, SiteCopy } from "../content/copy";
import { LOCALE_OPTIONS, localeOption } from "../lib/locale";

const props = defineProps<{ locale: Locale; copy: SiteCopy["nav"] }>();
const emit = defineEmits<{ select: [locale: Locale] }>();

const current = computed(() => localeOption(props.locale));
const groups = computed(() => [
  { key: "main", label: props.copy.language, options: LOCALE_OPTIONS.filter((option) => !option.machineTranslated) },
  { key: "machine", label: props.copy.machineTranslated, options: LOCALE_OPTIONS.filter((option) => option.machineTranslated) },
]);
</script>

<template>
  <SelectRoot :model-value="locale" @update:model-value="emit('select', $event as Locale)">
    <SelectTrigger class="keycap-btn language-trigger" :aria-label="`${copy.language}: ${current.autonym}`">
      <Languages :size="15" :stroke-width="2" aria-hidden="true" />
      <span class="language-trigger-name">{{ current.autonym }}</span>
      <ChevronDown class="language-trigger-chevron" :size="13" :stroke-width="2.2" aria-hidden="true" />
    </SelectTrigger>
    <SelectContent
      class="language-menu"
      position="popper"
      align="end"
      :side-offset="6"
      :collision-padding="12"
      :body-lock="false"
    >
      <SelectViewport>
        <SelectGroup v-for="group in groups" :key="group.key" class="language-menu-group">
          <SelectLabel :class="group.key === 'main' ? 'sr-only' : 'language-menu-label'">{{ group.label }}</SelectLabel>
          <SelectItem
            v-for="option in group.options"
            :key="option.id"
            :value="option.id"
            :lang="option.bcp47"
            class="language-menu-item"
          >
            <SelectItemText>{{ option.autonym }}</SelectItemText>
            <SelectItemIndicator><Check :size="14" :stroke-width="2.4" aria-hidden="true" /></SelectItemIndicator>
          </SelectItem>
        </SelectGroup>
      </SelectViewport>
    </SelectContent>
  </SelectRoot>
</template>
