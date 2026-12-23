<script setup lang="ts">
defineProps<{ id: string; title: string; lead?: string }>();
</script>

<template>
  <header class="group-head">
    <h1 :id="id" class="group-title">{{ title }}</h1>
    <p v-if="lead" class="group-lead">{{ lead }}</p>
    <slot />
  </header>
</template>

<style scoped>
/* DESIGN：30px 标题、6px 导语间距与 24px 组间距 */
.group-head {
  display: grid;
  gap: 6px;
  margin-bottom: 24px;
}
.group-title {
  font-size: 30px;
  font-weight: var(--bl2-ref-headline-lg-weight);
  line-height: 1.15;
  letter-spacing: -.025em;
  overflow-wrap: anywhere;
}
.group-lead {
  color: var(--bl2-fg-2);
  font-size: 13.5px;
  font-weight: var(--bl2-ref-body-weight);
  line-height: 1.6;
}
</style>
