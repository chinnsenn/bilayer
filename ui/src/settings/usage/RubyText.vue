<script setup lang="ts">
import type { Seg } from "./subtitlePreview";

defineProps<{ segs: Seg[] }>();
</script>

<template>
  <span class="[&_rt]:text-bl2-muted [&_rt]:text-[0.65em]">
    <template v-for="(seg, index) in segs" :key="index">
      <ruby v-if="seg.reading">{{ seg.text }}<rt>{{ seg.reading }}</rt></ruby>
      <template v-else>{{ seg.text }}</template>
    </template>
  </span>
</template>
