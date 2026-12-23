<!--
[INPUT]: Enabled public glossary sources.
[OUTPUT]: Linked provider and license attribution, including TVmaze share-alike terms.
[POS]: Shared attribution for AI defaults and About licensing; no remote data requests.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { useTranslation } from 'i18next-vue';
import type { GlossarySource } from '../../../../extension/src/glossary';
import { sourceAttribution, sourceLabels } from './glossarySources';
import tmdbLogo from '../../assets/tmdb-logo.svg?url';
defineProps<{ sources: readonly GlossarySource[] }>();
const { t } = useTranslation();
</script>
<template>
  <div class="glossary-attribution" :aria-label="t('aboutDataSources')">
    <span v-for="source in sources" :key="source">
      <a v-if="source === 'tmdb'" :href="sourceAttribution.tmdb.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"><img class="tmdb-attribution-logo" :src="tmdbLogo" :alt="t(sourceLabels.tmdb)" /></a>
      <a v-else :href="sourceAttribution[source].url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{{ t(sourceLabels[source]) }}<template v-if="sourceAttribution[source].license"> ({{ sourceAttribution[source].license }})</template> ↗</a>
      <span v-if="source === 'tmdb'" class="tmdb-attribution-line" lang="en">{{ t('aiTmdbAttribution') }}</span>
      <span v-if="source === 'tvmaze'"> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{{ t('glossaryShareAlikeLicense') }}</a></span>
      <span v-if="source === 'anilist'"> · {{ t('aiGlossaryAnilistTerms') }}</span>
    </span>
    <span v-if="!sources.length">{{ t('aiGlossaryNoSources') }}</span>
  </div>
</template>
<style scoped>
.glossary-attribution { display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.glossary-attribution a { display: inline-block; min-height: 24px; color: var(--bl2-action-fg); }
.tmdb-attribution-logo { display: inline-block; width: 61px; height: auto; vertical-align: middle; }
.tmdb-attribution-line { margin-inline-start: 8px; }
</style>
