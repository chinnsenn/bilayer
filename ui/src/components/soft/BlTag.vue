<script setup lang="ts">
const props = defineProps<{ variant?: "neutral" | "success" | "warning" | "error" | "mono" | "accent" | "amber" }>();
</script>
<template>
  <span class="bl2-tag" data-bl2-part="tag" :data-variant="props.variant ?? 'neutral'"><slot /></span>
</template>
