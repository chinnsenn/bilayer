<script setup lang="ts">
import { computed } from "vue";
import { SliderRoot, SliderTrack, SliderRange, SliderThumb, type SliderRootProps } from "reka-ui";
import { useSoftTheme } from "./theme";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<Omit<SliderRootProps, "modelValue" | "defaultValue" | "minStepsBetweenThumbs"> & { modelValue: number; formatValue?: (value: number) => string; hideOutput?: boolean }>(), { min: 0, max: 100, step: 1, thumbAlignment: "overflow", hideOutput: false });
const emit = defineEmits<{ "update:modelValue": [value: number]; valueCommit: [value: number] }>();
const { language } = useSoftTheme();
const values = computed(() => [props.modelValue]);
const formatted = computed(() => props.formatValue ? props.formatValue(props.modelValue) : new Intl.NumberFormat(language.value).format(props.modelValue));
function update(values: number[] | undefined) { const value = values?.[0]; if (!props.disabled && value !== undefined) emit("update:modelValue", value); }
function commit(values: number[]) { const value = values[0]; if (!props.disabled && value !== undefined) emit("valueCommit", value); }
</script>
<template>
  <div data-bl2-part="slider-wrap">
    <SliderRoot :model-value="values" :min="min" :max="max" :step="step" :disabled="disabled" :name="name" :required="required" :dir="dir" :orientation="orientation" :inverted="inverted" :thumb-alignment="thumbAlignment" :as="as" :as-child="asChild" data-bl2-part="slider" @update:model-value="update" @value-commit="commit">
      <SliderTrack class="bl2-slider-track"><SliderRange class="bl2-slider-range" /></SliderTrack>
      <SliderThumb v-bind="$attrs" data-bl2-part="slider-thumb" :aria-disabled="disabled || undefined" :aria-valuetext="formatted" />
    </SliderRoot>
    <output v-if="!hideOutput" aria-hidden="true" class="bl2-number">{{ formatted }}</output>
  </div>
</template>
