<script setup lang="ts">
import { computed, ref } from "vue";
import {
  TooltipArrow,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
  type TooltipContentEmits,
  type TooltipContentProps,
} from "reka-ui";
import { useSoftTheme } from "./theme";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{
  text: string;
  open?: boolean;
  defaultOpen?: boolean;
  disabled?: boolean;
  side?: TooltipContentProps["side"];
  align?: TooltipContentProps["align"];
  delayDuration?: number;
}>(), { open: undefined, side: "top", align: "center", delayDuration: 300 });
const emit = defineEmits<{ "update:open": [value: boolean]; escapeKeyDown: TooltipContentEmits["escapeKeyDown"] }>();
const { portalTarget } = useSoftTheme();
const localOpen = ref(props.defaultOpen === true);
const resolvedOpen = computed(() => props.open ?? localOpen.value);
function openChanged(value: boolean) { localOpen.value = value; emit("update:open", value); }
function handleKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !resolvedOpen.value) return;
  emit("escapeKeyDown", event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  // 就地关闭并阻断冒泡：宿主文档与封闭舞台都收不到，不会连带关掉外层对话框。
  event.stopImmediatePropagation();
  openChanged(false);
  // 焦点停在触发器，不因提示关闭而移动。
}
</script>
<template>
  <TooltipProvider :delay-duration="delayDuration">
    <TooltipRoot :open="resolvedOpen" :disabled="disabled" @update:open="openChanged">
      <TooltipTrigger v-if="$slots.trigger" as-child @keydown="handleKeydown">
        <slot name="trigger" :disabled="disabled" />
      </TooltipTrigger>
      <TooltipPortal v-if="portalTarget" :to="portalTarget">
        <TooltipContent v-bind="$attrs" data-bl2-part="tooltip" :side="side" :align="align" :side-offset="6" :collision-padding="12" @keydown="handleKeydown">
          {{ text }}
          <TooltipArrow data-bl2-part="tooltip-arrow" :width="12" :height="6" />
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
</template>
