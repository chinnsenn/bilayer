<script setup lang="ts">
const props = withDefaults(defineProps<{ modelValue?: string; disabled?: boolean; readonly?: boolean }>(), { modelValue: "" });
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
function update(event: Event) { if (!props.disabled && !props.readonly && event.target instanceof HTMLTextAreaElement) emit("update:modelValue", event.target.value); }
</script>
<template><textarea data-bl2-part="textarea" :value="modelValue" :disabled="disabled" :readonly="readonly" @input="update" /></template>
