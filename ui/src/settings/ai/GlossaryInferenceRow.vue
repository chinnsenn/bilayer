<!--
[INPUT]: One local AI glossary suggestion, the selected target language and parent mutation state.
[OUTPUT]: Compact spoiler-safe review controls with evidence, an explicitly revealed optional translation and accept or dismiss actions.
[POS]: Full glossary editor only. Review decisions use local glossary mutations.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlField from '@/components/soft/BlField.vue';
import BlInput from '@/components/soft/BlInput.vue';
import BlTag from '@/components/soft/BlTag.vue';
import { GLOSSARY_MAX_LABEL_LENGTH, type GlossaryInferenceCandidate } from '../../../../extension/src/glossary';
import { languageName } from './glossaryEditor';

type InferenceCandidateWithPair = GlossaryInferenceCandidate & {
  targetLanguage?: string;
  modelProviderId?: string;
  modelName?: string;
};
const props = defineProps<{ candidate: InferenceCandidateWithPair; targetLanguage: string; busy: boolean }>();
const emit = defineEmits<{ accept: [target?: string]; dismiss: []; editing: [active: boolean] }>();
const { t, i18next } = useTranslation();
const root = ref<HTMLElement>();
const target = ref('');
const targetOpen = ref(false);
const unresolved = computed(() => !props.candidate.entityId);
const candidateTargetLanguage = computed(() => props.candidate.targetLanguage || props.targetLanguage);
const pairLabel = computed(() => `${languageName(props.candidate.sourceLanguage, t, i18next.language)} → ${languageName(candidateTargetLanguage.value, t, i18next.language)}`);
const modelLabel = computed(() => props.candidate.modelName || props.candidate.modelProviderId || t('glossaryInferenceUnknownModel'));

async function toggleTarget() {
  if (props.busy || !unresolved.value) return;
  targetOpen.value = !targetOpen.value;
  if (!targetOpen.value) {
    target.value = '';
    emit('editing', false);
    return;
  }
  await nextTick();
  root.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
}
function accept() {
  if (props.busy) return;
  emit('accept', unresolved.value ? target.value.trim() || undefined : undefined);
}
function onKeydown(event: KeyboardEvent) {
  event.stopPropagation();
  if (!event.isComposing && event.key === 'Enter') {
    event.preventDefault();
    accept();
  }
}
</script>

<template>
  <li ref="root" class="glossary-inference-row">
    <div class="glossary-inference-source">
      <strong :lang="candidate.sourceLanguage" dir="auto">{{ candidate.source }}</strong>
      <BlTag>{{ t(candidate.confidence === 'verified' ? 'glossaryInferenceVerified' : 'glossaryInferenceUnverified') }}</BlTag>
    </div>
    <p class="glossary-inference-pair" :aria-label="pairLabel">{{ pairLabel }} · {{ t('glossaryInferenceModel', { p1: modelLabel }) }}</p>
    <p>{{ t(candidate.evidence === 'speaker' ? 'glossaryInferenceSpeaker' : 'glossaryInferenceMentions') }} · {{ t('glossaryInferenceOccurrences', { p1: candidate.occurrences }) }}</p>
    <BlField v-if="targetOpen && unresolved" :id="`glossary-inference-${candidate.candidateId}-target`" :label="t('glossaryInferenceOptionalTarget', { p1: languageName(candidateTargetLanguage, t, i18next.language) })">
      <template #default="{ control }">
        <BlInput v-bind="control" v-model="target" :lang="candidateTargetLanguage" dir="auto" :maxlength="GLOSSARY_MAX_LABEL_LENGTH" :disabled="busy" autocomplete="off" @focus="emit('editing', true)" @blur="emit('editing', false)" @keydown="onKeydown" @keyup.stop @keypress.stop />
      </template>
    </BlField>
    <div class="glossary-inference-actions">
      <BlButton v-if="unresolved" variant="text" :disabled="busy" :aria-expanded="targetOpen" :aria-controls="targetOpen ? `glossary-inference-${candidate.candidateId}-target` : undefined" @click="toggleTarget">{{ t(targetOpen ? 'glossaryCancelAction' : 'glossaryInferenceAddTarget') }}</BlButton>
      <BlButton :data-glossary-inference-action="candidate.candidateId" :disabled="busy" :aria-label="t('glossaryInferenceAcceptName', { p1: candidate.source })" @click="accept">{{ t('glossaryInferenceAccept') }}</BlButton>
      <BlButton variant="text" :disabled="busy" :aria-label="t('glossaryInferenceDismissName', { p1: candidate.source })" @click="emit('dismiss')">{{ t('glossaryInferenceDismiss') }}</BlButton>
    </div>
  </li>
</template>

<style scoped>
.glossary-inference-row { display: grid; gap: 6px; padding-block: 10px; border-top: 1px solid var(--bl2-rule); overflow-wrap: anywhere; }
.glossary-inference-row p { margin: 0; color: var(--bl2-muted); font-size: 13px; }
.glossary-inference-pair { font-size: 12px; }
.glossary-inference-source, .glossary-inference-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
</style>
