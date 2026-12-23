<script setup lang="ts">
import { computed } from "vue";
const props = withDefaults(defineProps<{ title?: string; headingLevel?: 2 | 3 | 4 | 5 | 6 }>(), { headingLevel: 3 });
const heading = computed(() => `h${props.headingLevel}`);
</script>
<template>
  <section class="bl2-card" data-bl2-part="card">
    <component :is="heading" v-if="title" class="bl2-card-title" data-bl2-type>{{ title }}</component>
    <div class="bl2-card-body"><slot /></div>
  </section>
</template>
