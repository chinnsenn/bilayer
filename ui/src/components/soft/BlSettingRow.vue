<script setup lang="ts">
import { useId } from "vue";
defineProps<{ label: string; hint?: string }>();
const describedBy = useId();
</script>
<template>
  <div class="bl2-setting-row" data-bl2-part="setting-row">
    <div class="bl2-row-copy">
      <span class="bl2-row-title"><span class="bl2-row-label">{{ label }}</span><slot name="badge" /></span>
      <p v-if="hint" :id="describedBy" class="bl2-row-hint">{{ hint }}</p>
    </div>
    <div class="bl2-row-control"><slot name="control" :describedBy="hint ? describedBy : undefined" /></div>
  </div>
</template>
