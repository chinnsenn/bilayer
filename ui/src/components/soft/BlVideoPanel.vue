<script setup lang="ts">
import { useId } from 'vue';
import { ArrowLeft, Settings, X } from '@lucide/vue';
import BlBrandMark from './BlBrandMark.vue';
import BlButton from './BlButton.vue';
withDefaults(defineProps<{ title: string; compact?: boolean; backLabel?: string; settingsLabel?: string; closeLabel?: string; disabled?: boolean }>(), { compact: false, disabled: false });
const emit = defineEmits<{ back: []; settings: []; close: [] }>();
const titleId = useId();
</script>
<template>
  <section class="bl2-video-panel" :class="{ 'is-compact': compact }" :aria-labelledby="titleId">
    <header class="bl2-video-panel-header">
      <BlButton v-if="backLabel" variant="quiet" size="sm" class="bl2-video-header-btn" :aria-label="backLabel" :disabled="disabled" @click="emit('back')"><ArrowLeft :size="15" :stroke-width="1.75" aria-hidden="true" /></BlButton>
      <BlBrandMark v-else :size="18" class="bl2-video-logo" /><h3 :id="titleId">{{ title }}</h3>
      <span class="bl2-video-header-actions">
        <BlButton v-if="settingsLabel" variant="quiet" size="sm" class="bl2-video-header-btn" :aria-label="settingsLabel" :disabled="disabled" @click="emit('settings')"><Settings :size="15" :stroke-width="1.75" aria-hidden="true" /></BlButton>
        <BlButton v-if="closeLabel" variant="quiet" size="sm" class="bl2-video-header-btn" :aria-label="closeLabel" :disabled="disabled" @click="emit('close')"><X :size="15" :stroke-width="1.75" aria-hidden="true" /></BlButton>
        <slot name="header" />
      </span>
    </header>
    <div class="bl2-video-panel-body"><slot /></div>
    <footer v-if="$slots.footer" class="bl2-video-panel-footer"><slot name="footer" /></footer>
  </section>
</template>
