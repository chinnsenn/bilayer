<script setup lang="ts">
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from "reka-ui";
import { ChevronRight } from "@lucide/vue";
defineOptions({ inheritAttrs: false });
withDefaults(defineProps<{ open?: boolean; defaultOpen?: boolean; label: string; hint?: string; disabled?: boolean }>(), { open: undefined });
const emit = defineEmits<{ "update:open": [value: boolean] }>();
function update(value: boolean) { emit("update:open", value); }
</script>
<template>
  <CollapsibleRoot v-slot="{ open: expanded }" v-bind="$attrs" class="bl2-disclosure" :open="open" :default-open="defaultOpen" :disabled="disabled" data-bl2-part="disclosure" @update:open="update">
    <CollapsibleTrigger class="bl2-disclosure-trigger">
      <span class="bl2-disclosure-copy">
        <span class="bl2-disclosure-label">{{ label }}</span>
        <span v-if="hint" class="bl2-disclosure-hint">{{ hint }}</span>
      </span>
      <span class="bl2-disclosure-meta">
        <slot name="summary" />
        <ChevronRight class="bl2-disclosure-chevron" :size="16" :stroke-width="1.75" aria-hidden="true" />
      </span>
    </CollapsibleTrigger>
    <CollapsibleContent class="bl2-disclosure-content" :inert="!expanded">
      <div class="bl2-disclosure-clip">
        <div class="bl2-disclosure-body"><slot /></div>
      </div>
    </CollapsibleContent>
  </CollapsibleRoot>
</template>
