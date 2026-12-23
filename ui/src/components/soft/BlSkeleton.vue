<script setup lang="ts">
withDefaults(defineProps<{ lines?: number; variant?: 'bars' | 'subtitle'; label: string }>(), { lines: 2, variant: 'bars' });
</script>
<template><div class="bl2-skeleton" :data-variant="variant" role="status"><span class="bl2-sr-only">{{ label }}</span><span v-if="variant === 'subtitle'" class="bl2-subtitle-shimmer" aria-hidden="true" /><template v-else><span v-for="line in lines" :key="line" class="bl2-skeleton-line" :style="{ width: `${100 - (line - 1) * 15}%` }" aria-hidden="true" /></template></div></template>
