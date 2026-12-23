<!--
[INPUT]: Initial local term values, language pair and parent mutation state.
[OUTPUT]: Validated term patches and editor ownership events; Enter saves and Escape cancels locally.
[POS]: Shared inline/add form in the settings glossary; subtitle prefills never leave this form before save.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlField from '@/components/soft/BlField.vue';
import BlInput from '@/components/soft/BlInput.vue';
import { validateTerm, type TermErrors, type TermValues } from './glossaryEditor';
const props = defineProps<{ initial: TermValues; sourceLanguage: string; targetLanguage: string; busy?: boolean; autofocus?: boolean; targetOptional?: boolean }>();
const emit = defineEmits<{ save: [values: TermValues]; cancel: []; editing: [active: boolean] }>();
const { t } = useTranslation();
const values = ref<TermValues>({ ...props.initial });
const errors = ref<TermErrors>({});
const root = ref<HTMLElement>();
const id = `glossary-term-${useId()}`;
const fields = computed(() => [
  { key: 'source' as const, label: t('glossarySourceField'), language: props.sourceLanguage },
  { key: 'target' as const, label: t('glossaryTargetField'), language: props.targetLanguage },
  { key: 'reading' as const, label: t('glossaryReadingField'), language: props.sourceLanguage },
  { key: 'aliases' as const, label: t('glossaryAliasesField'), language: props.sourceLanguage },
]);
function save() {
  if (props.busy) return;
  errors.value = validateTerm(values.value, t, { targetOptional: props.targetOptional });
  if (Object.keys(errors.value).length) {
    void nextTick(() => root.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
    return;
  }
  emit('save', { ...values.value });
}
function keyboard(event: KeyboardEvent) {
  event.stopPropagation();
  if (event.isComposing) return;
  if (event.key === 'Escape') { event.preventDefault(); if (!props.busy) emit('cancel'); }
  else if (event.key === 'Enter' && !(event.target instanceof HTMLElement && event.target.closest('button'))) {
    event.preventDefault(); save();
  }
}
onMounted(() => {
  emit('editing', true);
  if (props.autofocus) void nextTick(() => root.value?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }));
});
onBeforeUnmount(() => emit('editing', false));
</script>
<template>
  <form ref="root" class="glossary-term-form" data-glossary-form :aria-busy="busy || undefined" @submit.prevent="save" @keydown="keyboard" @keyup.stop @keypress.stop @focusin="emit('editing', true)">
    <BlField v-for="field in fields" :key="field.key" :id="`${id}-${field.key}`" :label="field.label" :error="errors[field.key]" :hint="field.key === 'aliases' ? t('glossaryAliasesPlaceholder') : undefined">
      <template #default="{ control }">
        <BlInput v-bind="control" v-model="values[field.key]" :lang="field.language" dir="auto" :disabled="busy" autocomplete="off" />
      </template>
    </BlField>
    <div class="glossary-form-actions">
      <BlButton variant="primary" :busy="busy" @click="save">{{ t('glossarySaveAction') }}</BlButton>
      <BlButton :disabled="busy" @click="emit('cancel')">{{ t('glossaryCancelAction') }}</BlButton>
    </div>
  </form>
</template>
<style scoped>
.glossary-term-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; min-width: 0; padding-block: 12px; }
.glossary-form-actions { display: flex; flex-wrap: wrap; gap: 8px; grid-column: 1 / -1; }
@media (max-width: 520px) { .glossary-term-form { grid-template-columns: minmax(0, 1fr); } }
</style>
