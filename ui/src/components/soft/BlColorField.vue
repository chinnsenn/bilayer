<script setup lang="ts">
defineOptions({ inheritAttrs: false });
const props = defineProps<{ modelValue: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
function change(event: Event) { if (!props.disabled && event.target instanceof HTMLInputElement && event.target.value !== props.modelValue) emit("update:modelValue", event.target.value); }
</script>
<template>
  <span data-bl2-part="color">
    <input v-bind="$attrs" type="color" :value="modelValue" :disabled="disabled" @change="change" />
    <span class="bl2-color-swatch" :style="{ backgroundColor: modelValue }" aria-hidden="true" />
  </span>
</template>
