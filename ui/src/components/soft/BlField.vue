<script setup lang="ts">
import { computed, useId } from "vue";
const props = defineProps<{ id?: string; label: string; hint?: string; error?: string }>();
const generated = useId();
const id = computed(() => props.id || `bl2-field-${generated}`);
const describedBy = computed(() => [props.hint ? `${id.value}-hint` : "", props.error ? `${id.value}-error` : ""].filter(Boolean).join(" ") || undefined);
const control = computed(() => ({ id: id.value, "aria-labelledby": `${id.value}-label`, "aria-describedby": describedBy.value, "aria-invalid": props.error ? true : undefined }));
</script>
<template>
  <div data-bl2-part="field">
    <label :id="`${id}-label`" :for="id" class="bl2-field-label">{{ label }}</label>
    <slot :control="control" />
    <p v-if="hint" :id="`${id}-hint`" class="bl2-field-hint">{{ hint }}</p>
    <p v-if="error" :id="`${id}-error`" class="bl2-field-error" role="alert">{{ error }}</p>
  </div>
</template>
