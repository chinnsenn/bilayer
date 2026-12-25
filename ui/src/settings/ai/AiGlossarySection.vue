<!--
[INPUT]: Shared glossary preference, live optional permission state and stored-work summaries.
[OUTPUT]: Glossary status, library navigation, and independent AI preferences with accessible paused-state explanations.
[POS]: Shared top-level glossary card in standalone and drawer AI settings.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlSettingRow from '@/components/soft/BlSettingRow.vue';
import BlSwitch from '@/components/soft/BlSwitch.vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlNotice from '@/components/soft/BlNotice.vue';
import BlCard from '@/components/soft/BlCard.vue';
import BlDisclosure from '@/components/soft/BlDisclosure.vue';
import BlTag from '@/components/soft/BlTag.vue';
import { useSettingsContext } from '../context';
import { useGlossaryPermission } from './useGlossaryPermission';
import { requestGlossary } from './glossaryEditor';
import { GLOSSARY_DEFAULT_SOURCES, type GlossarySource } from '../../../../extension/src/glossary';
import { configuredSources, sourceAttribution, sourceLabels } from './glossarySources';
import GlossaryAttribution from './GlossaryAttribution.vue';
import TmdbSettings from './TmdbSettings.vue';
const { t } = useTranslation();
const { store, openGlossary } = useSettingsContext();
const enabledSources = computed(() => configuredSources(store.settings.value?.aiGlossarySources));
const publicSources = computed(() => enabledSources.value.filter((source) => source !== 'tmdb'));
const permission = useGlossaryPermission(() => enabledSources.value);
const missingPublicSources = computed(() => permission.unavailableSources.value.filter((source) => source !== 'tmdb'));
const tmdbActive = ref(false);
const authorizedCount = computed(() => {
  if (!glossaryEnabled.value || publicSources.value.some((source) => permission.bySource.value[source] === undefined)) return null;
  return publicSources.value.filter((source) => permission.bySource.value[source] === true).length + Number(tmdbActive.value);
});
const unavailableLabel = computed(() => missingPublicSources.value.map((source) => t(sourceLabels[source])).join(' · '));
const glossaryEnabled = computed(() => store.settings.value?.aiGlossaryEnabled ?? false);
const inferenceEnabled = computed(() => store.settings.value?.aiGlossaryInferenceEnabled === true);
const inferenceBusy = ref(false);
const plotEnabled = computed(() => store.settings.value?.aiGlossaryPlotEnabled === true);
const plotBusy = ref(false);
async function togglePlot(next: boolean) {
  if (plotBusy.value) return;
  plotBusy.value = true;
  try {
    await store.apply({ aiGlossaryPlotEnabled: next });
  } finally { plotBusy.value = false; }
}
async function toggleInference(next: boolean) {
  if (inferenceBusy.value) return;
  inferenceBusy.value = true;
  try {
    await store.apply({ aiGlossaryInferenceEnabled: next });
  } finally { inferenceBusy.value = false; }
}
const glossaryBusy = ref(false);
const storedCount = ref<number | null>(null);
const storedEntries = ref(0);
const pendingCount = ref(0);
let countAttempt = 0;
onBeforeUnmount(() => { countAttempt++; });
watch(() => store.settings.value?.myLanguage ?? (store.settings.value ? 'en' : undefined), async (language) => {
  const attempt = ++countAttempt;
  if (!language) return;
  const response = await requestGlossary({ action: 'list', mediaId: '', sourceLanguage: language, targetLanguage: language });
  if (attempt !== countAttempt || !response.ok) return;
  storedCount.value = response.works?.length ?? 0;
  storedEntries.value = response.works?.reduce((total, work) => total + (work.entryCount ?? 0), 0) ?? 0;
  pendingCount.value = response.works?.reduce((total, work) => total + (work.pendingInferenceCount ?? 0), 0) ?? 0;
}, { immediate: true });
async function toggleGlossary(next: boolean) {
  if (glossaryBusy.value) return;
  glossaryBusy.value = true;
  try {
    if (next && !await permission.authorize(publicSources.value)) return;
    await store.apply({ aiGlossaryEnabled: next });
  } finally { glossaryBusy.value = false; }
}
async function toggleSource(source: GlossarySource, next: boolean) {
  if (glossaryBusy.value || permission.requesting.value) return;
  glossaryBusy.value = true;
  try {
    if (next && glossaryEnabled.value && !await permission.authorize([source])) return;
    const sources: GlossarySource[] = GLOSSARY_DEFAULT_SOURCES.filter((value) => value === source ? next : enabledSources.value.includes(value));
    if (enabledSources.value.includes('tmdb')) sources.push('tmdb');
    await store.apply({ aiGlossarySources: sources });
  } finally { glossaryBusy.value = false; }
}
async function reauthorize() {
  if (glossaryEnabled.value) await permission.authorize(publicSources.value);
  else await toggleGlossary(true);
}
</script>
<template>
  <BlCard v-if="store.settings.value" :title="t('aiGlossarySectionTitle')" :heading-level="2" class="ai-glossary-section">
    <BlSettingRow :label="t('aiGlossaryLabel')" :hint="t('aiGlossaryHint')">
      <template #control="{ describedBy }"><BlSwitch :model-value="glossaryEnabled" :disabled="glossaryBusy" :aria-label="t('aiGlossaryLabel')" :aria-describedby="[describedBy, 'ai-glossary-disclosure'].filter(Boolean).join(' ')" @update:model-value="toggleGlossary" /></template>
    </BlSettingRow>
    <div class="ai-glossary-links">
      <button type="button" data-glossary-manage class="ai-glossary-link" @click="openGlossary?.()">
        <span class="ai-glossary-link-label">{{ t('glossaryManageAction') }}</span>
        <span class="ai-glossary-link-value">
          <span v-if="storedCount !== null">{{ t('aiGlossaryLibrarySummary', { p1: t('aiGlossaryWorkCount', { count: storedCount, p1: String(storedCount) }), p2: t('glossaryEntryCount', { count: storedEntries, p1: String(storedEntries) }) }) }}</span>
          <span v-if="pendingCount">{{ t('aiGlossaryPendingCount', { p1: pendingCount }) }}</span>
          <span v-if="!glossaryEnabled">{{ t('aiGlossaryPaused') }}</span>
          <b aria-hidden="true">›</b>
        </span>
      </button>
      <BlDisclosure class="ai-glossary-sources" :label="t('aiGlossarySourcesRow')" :unmount-on-hide="false">
        <template #summary><span v-if="glossaryEnabled" class="ai-glossary-source-tags"><BlTag v-for="source in publicSources" :key="source">{{ t(sourceLabels[source]) }}</BlTag><BlTag v-if="enabledSources.includes('tmdb')">{{ t(sourceLabels.tmdb) }}</BlTag></span></template>
        <p>{{ t('aiGlossaryDisclosure') }}</p>
        <p v-if="authorizedCount !== null">{{ t('aiGlossaryAuthorizedCount', { p1: authorizedCount }) }}</p>
        <BlSettingRow v-for="source in GLOSSARY_DEFAULT_SOURCES" :key="source" :label="t(sourceLabels[source])" :hint="t(sourceAttribution[source].hint)">
          <template #control="{ describedBy }"><BlSwitch :model-value="enabledSources.includes(source)" :disabled="glossaryBusy || permission.requesting.value" :aria-label="t('aiGlossarySourceToggle', { p1: t(sourceLabels[source]) })" :aria-describedby="describedBy" @update:model-value="toggleSource(source, $event)" /></template>
        </BlSettingRow>
        <TmdbSettings :selected="enabledSources.includes('tmdb')" :granted="permission.bySource.value.tmdb" :glossary-enabled="glossaryEnabled" @activity="tmdbActive = $event" />
        <GlossaryAttribution :sources="enabledSources" />
      </BlDisclosure>
    </div>
    <div v-if="permission.denied.value" class="ai-glossary-permission-error">
      <p role="alert">{{ t('aiGlossaryPermissionDenied') }} {{ t('aiGlossarySafariPermission') }}</p>
      <BlButton :busy="permission.requesting.value || glossaryBusy" @click="reauthorize">{{ t('glossaryReauthorize') }}</BlButton>
    </div>
    <BlNotice v-else-if="glossaryEnabled && missingPublicSources.length" state="warning" :message="t(permission.partiallyGranted.value ? 'aiGlossaryPermissionPartial' : 'aiGlossaryPermissionRevoked', { p1: unavailableLabel })"><template #action><BlButton :busy="permission.requesting.value" @click="reauthorize">{{ t('glossaryReauthorize') }}</BlButton></template></BlNotice>
    <div class="ai-glossary-options">
      <h3>{{ t('aiGlossaryEnhancements') }}</h3>
      <p v-if="!glossaryEnabled" id="ai-glossary-enhancements-paused">{{ t('aiGlossaryEnhancementsPaused') }}</p>
      <BlSettingRow :label="t('aiGlossaryInferenceLabel')" :hint="t('aiGlossaryInferenceHint')">
        <template #control="{ describedBy }"><BlSwitch :model-value="inferenceEnabled" :disabled="inferenceBusy" :aria-label="t('aiGlossaryInferenceLabel')" :aria-describedby="[describedBy, !glossaryEnabled && 'ai-glossary-enhancements-paused'].filter(Boolean).join(' ')" @update:model-value="toggleInference" /></template>
      </BlSettingRow>
      <BlSettingRow :label="t('aiGlossaryPlotLabel')" :hint="t('aiGlossaryPlotHint')">
        <template #control="{ describedBy }"><BlSwitch :model-value="plotEnabled" :disabled="plotBusy" :aria-label="t('aiGlossaryPlotLabel')" :aria-describedby="[describedBy, !glossaryEnabled && 'ai-glossary-enhancements-paused'].filter(Boolean).join(' ')" @update:model-value="togglePlot" /></template>
      </BlSettingRow>
      <BlDisclosure :label="t('aiGlossaryUsageDetails')">
        <p>{{ t('aiGlossaryInferenceEstimate') }}</p>
        <p>{{ t('aiGlossaryPlotEstimate') }}</p>
      </BlDisclosure>
    </div>
    <p id="ai-glossary-disclosure" class="ai-glossary-consent">{{ t('aiGlossaryPermissionSummary') }}</p>
  </BlCard>
</template>
<style scoped>
.ai-glossary-section { min-width: 0; }
.ai-glossary-section p { margin: 0; color: var(--bl2-muted); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.ai-glossary-links { display: grid; margin: 4px 16px 0; border-top: 1px solid var(--bl2-rule); }
.ai-glossary-link { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; min-height: 48px; padding: 8px 0; border: 0; border-bottom: 1px solid var(--bl2-rule); background: transparent; color: var(--bl2-fg); font: inherit; text-align: start; cursor: pointer; }
.ai-glossary-link:focus-visible { outline: 2px solid var(--bl2-focus); outline-offset: 2px; border-radius: 6px; }
.ai-glossary-link-label { font-size: 14px; font-weight: 700; }
.ai-glossary-link-value { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; color: var(--bl2-muted); font-size: 13px; }
.ai-glossary-link-value b { color: var(--bl2-action-fg); }
@media (hover: hover) and (pointer: fine) { .ai-glossary-link:hover .ai-glossary-link-label { color: var(--bl2-action-fg); } }
.ai-glossary-sources { border-bottom: 1px solid var(--bl2-rule); }
.ai-glossary-sources :deep(.bl2-disclosure-body) { display: grid; gap: 8px; }
.ai-glossary-source-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.ai-glossary-permission-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; padding-inline: 16px; }
.ai-glossary-section .ai-glossary-consent { padding: 12px 16px; border-top: 1px solid var(--bl2-rule); font-size: 12px; }
.ai-glossary-options { padding: 12px 16px; }
.ai-glossary-options h3 { margin: 0 0 4px; font-size: 14px; }
.ai-glossary-options :deep(.bl2-disclosure-body) { display: grid; gap: 8px; }
.ai-glossary-section :deep(.bl2-card-body > .bl2-notice) { margin: 12px 16px; }
.ai-glossary-permission-error p { color: var(--bl2-status-error-fg); flex: 1 1 260px; }
</style>
