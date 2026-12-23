<!--
[INPUT]: One glossary entry, fixed language pair and current edit state.
[OUTPUT]: Accessible term row, neutral provenance and local inline editing actions.
[POS]: Full settings glossary row, shared by visible, spoiler and deleted groups.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlTag from '@/components/soft/BlTag.vue';
import BlTooltip from '@/components/soft/BlTooltip.vue';
import type { GlossaryEntry } from '../../../../extension/src/glossary';
import { entryDisplaySource, entryMissingSource, entrySourceKey, languageName, type TermValues } from './glossaryEditor';
import { sourceLabels } from './glossarySources';
import GlossaryTermForm from './GlossaryTermForm.vue';
const props = defineProps<{ entry: GlossaryEntry; sourceLanguage: string; targetLanguage: string; editing?: boolean; busy?: boolean }>();
const emit = defineEmits<{ edit: []; save: [values: TermValues]; cancel: []; delete: []; restore: []; editing: [active: boolean] }>();
const { t, i18next } = useTranslation();
/** 只有其他语言（桥接）名字：字幕匹配不到，行内直接提供“补原名”。 */
const missingSource = computed(() => entryMissingSource(props.entry, props.sourceLanguage));
const bridgeName = computed(() => props.entry.bridgeNames?.[0]?.text);
const missingTag = computed(() => t('glossaryMissingSourceTag', { p1: languageName(props.sourceLanguage, t, i18next.language) }));
const source = computed(() => props.entry.names[props.sourceLanguage]);
const target = computed(() => props.entry.names[props.targetLanguage]);
const provenance = computed(() => t(entrySourceKey(props.entry, props.sourceLanguage, props.targetLanguage)));
const automatic = computed(() => props.entry.automaticNames?.[props.targetLanguage]?.label ?? props.entry.automaticNames?.[props.sourceLanguage]?.label);
const suggestion = computed(() => {
  const name = props.entry.automaticNames?.[props.targetLanguage];
  return !props.entry.deleted && target.value?.source === 'llm' && name?.label && name.label !== target.value.label ? name : null;
});
const provenanceSources = computed(() => [...new Set([
  ...[source.value, target.value].flatMap((name) => name?.sources ?? (name && name.source !== 'user' && name.source !== 'llm' ? [name.source] : [])),
  ...(props.entry.bridgeNames ?? []).map((name) => name.source).filter((value) => value !== 'user' && value !== 'llm'),
])].map((value) => t(sourceLabels[value])).join(' · '));
function useSuggestion() {
  if (props.busy || !suggestion.value?.label) return;
  emit('save', { ...initial.value, target: suggestion.value.label });
}
const canRestore = computed(() => Boolean(props.entry.deleted || (props.entry.automaticNames && [source.value, target.value].some((name) => name?.source === 'user'))));
const initial = computed<TermValues>(() => ({ source: source.value?.label ?? '', target: target.value?.label ?? '', reading: source.value?.reading ?? '', aliases: (source.value?.aliases ?? []).join(', ') }));
const accessibleName = computed(() => t('glossaryEntryAccessibleName', { p1: source.value?.label ?? bridgeName.value ?? props.entry.entityId, p2: target.value?.label || t('glossaryMissingTranslation'), p3: provenance.value }));
</script>
<template>
  <article class="glossary-entry" :data-glossary-entry="entry.entityId" :aria-label="accessibleName" tabindex="-1">
    <p v-if="editing && missingSource && bridgeName" class="glossary-entry-meta" dir="auto">{{ bridgeName }}</p>
    <GlossaryTermForm v-if="editing" :initial="initial" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" :target-optional="!target?.label" autofocus @save="emit('save', $event)" @cancel="emit('cancel')" @editing="emit('editing', $event)" />
    <template v-else>
      <div class="glossary-entry-copy">
        <div class="glossary-entry-names">
          <span v-if="missingSource && bridgeName" dir="auto">{{ bridgeName }}</span>
          <span v-else :lang="sourceLanguage" dir="auto">{{ source?.label ?? entry.entityId }} <small v-if="source?.reading">({{ source.reading }})</small></span>
          <span aria-hidden="true">→</span>
          <span :lang="targetLanguage" dir="auto">{{ target?.label || '—' }}</span>
        </div>
        <p v-if="source?.aliases?.length" class="glossary-entry-meta">{{ t('glossaryAliasesField') }}: <span v-for="(alias, index) in source.aliases" :key="index" :lang="sourceLanguage" dir="auto">{{ index ? ', ' : '' }}{{ alias }}</span></p>
        <p v-if="missingSource" class="glossary-entry-meta"><BlTag variant="warning">{{ missingTag }}</BlTag></p>
        <p v-if="!target?.label && !entry.deleted && !missingSource" class="glossary-entry-meta">{{ t('glossaryMissingTranslationHint') }}</p>
        <p v-if="suggestion" class="glossary-entry-meta">{{ t('glossaryAutomaticSuggestion', { p1: t(sourceLabels[suggestion.source]), p2: suggestion.label }) }} <BlButton data-glossary-use-suggestion variant="text" size="sm" :disabled="busy" :aria-label="t('glossaryUseSuggestedName', { p1: suggestion.label })" @click="useSuggestion">{{ t('glossaryUseSuggestion') }}</BlButton></p>
      </div>
      <BlTooltip v-if="automatic && provenance === t('glossarySourceUserEdited')" :text="t('glossaryAutomaticValue', { p1: automatic })">
        <template #trigger><BlTag tabindex="0">{{ provenance }}</BlTag></template>
      </BlTooltip>
      <BlTooltip v-else-if="provenanceSources" :text="provenanceSources"><template #trigger><BlTag tabindex="0">{{ provenance }}</BlTag></template></BlTooltip>
      <BlTag v-else>{{ provenance }}</BlTag>
      <div class="glossary-entry-actions">
        <BlButton v-if="!entry.deleted" data-glossary-edit :variant="missingSource ? 'secondary' : 'text'" size="sm" :disabled="busy" :aria-expanded="editing || false" :aria-label="`${t(missingSource ? 'glossaryMissingSourceAction' : 'glossaryEditAction')}: ${source?.label ?? bridgeName ?? entry.entityId}`" @click="emit('edit')">{{ t(missingSource ? 'glossaryMissingSourceAction' : 'glossaryEditAction') }}</BlButton>
        <BlButton v-if="canRestore" data-glossary-restore variant="text" size="sm" :disabled="busy" @click="emit('restore')">{{ t(entry.deleted ? 'glossaryUndeleteAction' : 'glossaryRestoreAction') }}</BlButton>
        <BlButton v-if="!entry.deleted" variant="danger-text" size="sm" :disabled="busy" :aria-label="`${t('glossaryDeleteAction')}: ${entryDisplaySource(entry, sourceLanguage)}`" @click="emit('delete')">{{ t('glossaryDeleteAction') }}</BlButton>
      </div>
    </template>
  </article>
</template>
<style scoped>
.glossary-entry { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; border-bottom: 1px solid var(--bl2-rule); padding-block: 14px; min-width: 0; }
.glossary-entry-copy { flex: 1 1 240px; min-width: 0; }
.glossary-entry-names { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 14px; color: var(--bl2-fg); overflow-wrap: anywhere; }
.glossary-entry-names small, .glossary-entry-meta { color: var(--bl2-muted); font-size: 12px; line-height: 1.5; }
.glossary-entry-meta { margin: 4px 0 0; overflow-wrap: anywhere; }
.glossary-entry-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.glossary-entry :deep([data-bl2-part='button']) { min-height: 28px; min-width: 28px; }
.glossary-entry :deep(.glossary-term-form) { width: 100%; }
.glossary-entry:focus-visible { outline: 2px solid var(--bl2-focus); outline-offset: 3px; }
</style>
