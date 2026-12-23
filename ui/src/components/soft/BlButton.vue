<script setup lang="ts">
import { Primitive, type PrimitiveProps } from "reka-ui";
const props = withDefaults(defineProps<PrimitiveProps & { variant?: "primary" | "secondary" | "text" | "quiet" | "danger" | "danger-text" | "icon"; size?: "md" | "sm"; disabled?: boolean; busy?: boolean }>(), { as: "button", variant: "secondary", size: "md" });
const emit = defineEmits<{ click: [event: MouseEvent] }>();
function blockDisabled(event: Event) {
  if (!props.disabled && !props.busy) return false;
  event.preventDefault(); event.stopImmediatePropagation(); return true;
}
function activate(event: MouseEvent) { if (!blockDisabled(event)) emit("click", event); }
function guard(event: KeyboardEvent) { if (event.key === "Enter" || event.key === " ") blockDisabled(event); }
</script>
<template>
  <Primitive :as="as" :as-child="asChild" :class="{ 'bl2-button-face': asChild }" :type="!asChild && as === 'button' ? 'button' : undefined" :disabled="!asChild && as === 'button' && (disabled || busy) ? true : undefined" :aria-disabled="disabled || busy || undefined" :aria-busy="busy || undefined" :tabindex="(asChild || as !== 'button') && (disabled || busy) ? -1 : undefined" data-bl2-part="button" :data-variant="variant" :data-size="size" @click.capture="blockDisabled" @click="activate" @keydown.capture="guard">
    <slot v-if="asChild" />
    <span v-else class="bl2-button-face"><slot /></span>
  </Primitive>
</template>
