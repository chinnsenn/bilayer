<!--
[INPUT]: Authorized playback identity or standalone settings identity and remote availability.
[OUTPUT]: One-click work selection, explicit QID binding and local glossary creation.
[POS]: Full glossary identification/rebinding form; remote search uses work titles only.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlField from '@/components/soft/BlField.vue';
import BlInput from '@/components/soft/BlInput.vue';
import BlDisclosure from '@/components/soft/BlDisclosure.vue';
import type { GlossaryCandidate, GlossaryMessage, GlossaryResponse, GlossarySource } from '../../../../extension/src/glossary';
import { requestGlossary } from './glossaryEditor';
import { candidateKey, candidateLinks, candidateSelection, candidateSource, lookupFailureText, sourceLabels, type WorkSelection } from './glossarySources';
const props = defineProps<{ identity: Pick<GlossaryMessage, 'mediaId' | 'contextKey' | 'sourceLanguage' | 'targetLanguage' | 'netflixId' | 'netflixKind'>; title?: string; busy?: boolean; remoteDisabled?: boolean; unavailableSources?: readonly GlossarySource[] }>();
const emit = defineEmits<{ select: [selection: WorkSelection]; failure: [response: GlossaryResponse]; lookup: [response: GlossaryResponse]; editing: [active: boolean] }>();
const { t } = useTranslation();
const query = ref(props.title ?? '');
const localTitle = ref(props.title ?? '');
const qid = ref('');
const qidError = ref('');
const searching = ref(false);
const searched = ref(false);
const candidates = ref<GlossaryCandidate[]>([]);
const lookupMessage = ref('');
function unavailable(candidate: GlossaryCandidate): boolean {
  const source = candidateSource(candidate);
  return Boolean(props.remoteDisabled || (source && props.unavailableSources?.includes(source)));
}
function select(candidate: GlossaryCandidate) {
  if (!props.busy && !unavailable(candidate)) emit('select', candidateSelection(candidate));
}
function candidateDetail(candidate: GlossaryCandidate): string {
  return [candidate.year, candidate.kind ? t(candidate.kind === 'series' ? 'glossaryWorkSeries' : 'glossaryWorkStandalone') : '',
    candidateSource(candidate) ? t(sourceLabels[candidateSource(candidate)!]) : '', candidate.description].filter(Boolean).join(' · ');
}
let alive = true;
onBeforeUnmount(() => { alive = false; emit('editing', false); });
async function search() {
  if (!query.value.trim() || searching.value || props.remoteDisabled || props.busy) return;
  searching.value = true;
  const response = await requestGlossary({ ...props.identity, action: 'search', query: query.value.trim() });
  if (!alive) return;
  searching.value = false;
  searched.value = true;
  candidates.value = response.ok ? response.candidates ?? [] : [];
  lookupMessage.value = lookupFailureText(response, t);
  emit('lookup', response);
  if (!response.ok) emit('failure', response);
}
function bindQid() {
  const value = qid.value.trim().toUpperCase();
  qidError.value = /^Q[1-9]\d{0,15}$/.test(value) ? '' : t('glossaryInvalidQid');
  if (!qidError.value && !props.remoteDisabled && !props.unavailableSources?.includes('wikidata') && !props.busy) emit('select', { qid: value });
}
function createLocal() {
  if (!props.busy) emit('select', { title: localTitle.value.trim() || props.title || t('glossaryLocalVideoTitle') });
}
function keyboard(event: KeyboardEvent) {
  event.stopPropagation();
  if (event.key === 'Escape') event.preventDefault();
}
</script>
<template>
  <section class="glossary-work-selector" data-glossary-work-form :aria-label="t('glossarySpecify')" @focusin="emit('editing', true)" @keydown="keyboard" @keyup.stop @keypress.stop>
    <p>{{ t('glossaryChangeExplanation') }}</p>
    <p>{{ t(identity.netflixId && identity.netflixKind !== 'standalone' ? 'glossaryNetflixBindingHint' : 'glossaryVideoBindingHint') }}</p>
    <form class="glossary-search-work" @submit.prevent="search">
      <BlField id="glossary-work-search" :label="t('glossarySearchLabel')">
        <template #default="{ control }"><BlInput v-bind="control" v-model="query" :placeholder="t('glossarySearchPlaceholder')" :disabled="busy || searching || remoteDisabled" /></template>
      </BlField>
      <BlButton :disabled="!query.trim() || remoteDisabled || busy" :busy="searching" @click="search">{{ t('glossarySearchAction') }}</BlButton>
    </form>
    <div v-if="candidates.length" class="glossary-candidates" role="group" :aria-label="t('glossaryCandidatesLabel')">
      <div v-for="candidate in candidates" :key="candidateKey(candidate)" class="glossary-candidate">
        <div class="glossary-candidate-copy"><strong :lang="identity.targetLanguage" dir="auto">{{ candidate.title }}</strong><p dir="auto">{{ candidateDetail(candidate) }}</p><a v-for="link in candidateLinks(candidate)" :key="link.source" :href="link.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" :aria-label="t('glossarySourceWorkLink', { p1: t(sourceLabels[link.source]), p2: link.id })">{{ t(sourceLabels[link.source]) }} {{ link.id }} ↗</a></div>
        <BlButton :disabled="busy || unavailable(candidate)" :aria-label="t('glossarySelectCandidate', { p1: candidate.title, p2: candidateDetail(candidate) })" @click="select(candidate)">{{ t('glossarySelectAction') }}</BlButton>
      </div>
    </div>
    <p v-else-if="searched && !searching" role="status">{{ t('glossaryNoCandidatesRecovery') }}</p>
    <p v-if="lookupMessage" role="status">{{ lookupMessage }}</p>
    <BlDisclosure :label="t('glossaryManualOptions')">
      <form class="glossary-search-work" @submit.prevent="bindQid">
        <BlField id="glossary-manual-qid" :label="t('glossaryQidLabel')" :error="qidError"><template #default="{ control }"><BlInput v-bind="control" v-model="qid" :placeholder="t('glossaryQidPlaceholder')" :disabled="busy || remoteDisabled || unavailableSources?.includes('wikidata')" /></template></BlField>
        <BlButton :disabled="busy || remoteDisabled || unavailableSources?.includes('wikidata')" @click="bindQid">{{ t('glossaryBindQid') }}</BlButton>
      </form>
      <form class="glossary-search-work" @submit.prevent="createLocal">
        <BlField id="glossary-local-title" :label="t('glossaryLocalTitleLabel')"><template #default="{ control }"><BlInput v-bind="control" v-model="localTitle" :disabled="busy" /></template></BlField>
        <BlButton :disabled="busy" @click="createLocal">{{ t('glossaryCreateLocal') }}</BlButton>
      </form>
    </BlDisclosure>
    <BlButton v-if="identity.mediaId" :disabled="busy" @click="createLocal">{{ t('glossaryCreateForVideo') }}</BlButton>
  </section>
</template>
<style scoped>
.glossary-work-selector { display: grid; gap: 14px; min-width: 0; }
.glossary-work-selector p { margin: 0; color: var(--bl2-muted); font-size: 13px; line-height: 1.5; }
.glossary-search-work, .glossary-candidate { display: flex; align-items: end; flex-wrap: wrap; gap: 12px; }
.glossary-search-work > :first-child, .glossary-candidate-copy { flex: 1 1 220px; min-width: 0; }
.glossary-candidates { display: grid; gap: 14px; }
.glossary-candidate { align-items: center; padding-block: 12px; border-bottom: 1px solid var(--bl2-rule); }
.glossary-candidate-copy { overflow-wrap: anywhere; }
.glossary-candidate-copy strong { color: var(--bl2-fg); margin-inline-end: 8px; }
.glossary-candidate-copy a { display: inline-block; min-height: 24px; color: var(--bl2-action-fg); }
.glossary-work-selector :deep(.bl2-disclosure-body) { display: grid; gap: 14px; }
</style>
