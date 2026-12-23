<script setup lang="ts">
import BlSkeleton from './BlSkeleton.vue';
withDefaults(defineProps<{ upper: string; lower: string; upperLang?: string; lowerLang?: string; loading?: boolean; loadingLabel: string }>(), { upperLang: 'ja', lowerLang: 'zh-CN' });
</script>
<template><div class="bl2-subtitle-sample"><slot name="background" /><div class="bl2-subtitle-lines"><span class="bl2-subtitle-upper" :lang="upperLang">{{ upper }}</span><span class="bl2-subtitle-lower" :lang="lowerLang">{{ lower }}</span><BlSkeleton v-if="loading" variant="subtitle" :label="loadingLabel" /></div></div></template>
