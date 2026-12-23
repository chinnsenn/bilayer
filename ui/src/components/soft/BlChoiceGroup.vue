<script setup lang="ts">
import { RadioGroupRoot, RadioGroupItem, RadioGroupIndicator, type RadioGroupRootProps } from "reka-ui";
const props = withDefaults(defineProps<Omit<RadioGroupRootProps, "modelValue" | "defaultValue"> & { modelValue?: string; variant?: "row" | "tile"; options: readonly { value: string; label: string; description?: string; disabled?: boolean }[] }>(), { variant: "row" });
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
function update(value: unknown) { if (!props.disabled && typeof value === "string") emit("update:modelValue", value); }
</script>
<template>
  <RadioGroupRoot :as="as" :as-child="asChild" :model-value="modelValue" :disabled="disabled" :name="name" :required="required" :dir="dir" :loop="loop" :orientation="orientation" data-bl2-part="choice-group" :data-variant="variant" @update:model-value="update">
    <div v-for="option in options" :key="option.value" class="bl2-choice-entry">
      <RadioGroupItem :value="option.value" :disabled="option.disabled" data-bl2-part="choice"><span class="bl2-choice-dot" aria-hidden="true"><RadioGroupIndicator>●</RadioGroupIndicator></span><span class="bl2-choice-copy"><span>{{ option.label }}</span><span v-if="option.description" class="bl2-field-hint">{{ option.description }}</span></span></RadioGroupItem>
      <slot name="action" :option="option" />
    </div>
  </RadioGroupRoot>
</template>
