<script setup lang="ts">
import { computed } from "vue";
import BlButton from "./BlButton.vue";
import { stepValue } from "./stepper";
import { useSoftTheme } from "./theme";
const props = withDefaults(defineProps<{ modelValue: number; min: number; max: number; step: number; disabled?: boolean; decreaseLabel: string; increaseLabel: string; formatValue?: (value: number) => string; ariaLive?: "off" | "polite" }>(), { ariaLive: "off" });
const emit = defineEmits<{ "update:modelValue": [value: number] }>();
const { language } = useSoftTheme();
const previous = computed(() => stepValue(props.modelValue, -1, props));
const next = computed(() => stepValue(props.modelValue, 1, props));
const formatted = computed(() => props.formatValue ? props.formatValue(props.modelValue) : new Intl.NumberFormat(language.value).format(props.modelValue));
function update(value: number) { if (!props.disabled && value !== props.modelValue) emit("update:modelValue", value); }
</script>
<template>
  <div role="group" data-bl2-part="stepper">
    <BlButton variant="icon" :disabled="disabled || previous === modelValue" :aria-label="decreaseLabel" @click="update(previous)"><span aria-hidden="true">−</span></BlButton>
    <output :aria-live="ariaLive" class="bl2-number">{{ formatted }}</output>
    <BlButton variant="icon" :disabled="disabled || next === modelValue" :aria-label="increaseLabel" @click="update(next)"><span aria-hidden="true">+</span></BlButton>
  </div>
</template>
