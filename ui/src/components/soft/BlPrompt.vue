<script setup lang="ts">
import { useId } from 'vue';
import { X } from '@lucide/vue';
import BlButton from './BlButton.vue';
withDefaults(defineProps<{
  title: string; message?: string; state?: 'default' | 'error' | 'success' | 'warning';
  variant?: 'card' | 'first-run'; closeLabel?: string; announce?: boolean; chip?: string; arrowX?: number;
  primaryLabel?: string; secondaryLabel?: string; dismissLabel?: string; busy?: boolean; disabled?: boolean;
}>(), { state: 'default', variant: 'card', announce: true });
const emit = defineEmits<{ primary: []; secondary: []; dismiss: []; close: [] }>();
const titleId = useId();
</script>
<template>
  <section class="bl2-prompt" :data-state="state" :data-variant="variant" :aria-labelledby="titleId">
    <div class="bl2-prompt-copy" :role="announce ? 'status' : undefined" :aria-live="announce ? 'polite' : undefined" :aria-busy="busy || undefined" aria-atomic="true">
      <h3 :id="titleId" class="bl2-prompt-title">{{ title }}</h3>
      <p v-if="message" class="bl2-prompt-message">{{ message }}</p>
    </div>
    <BlButton v-if="closeLabel" variant="quiet" size="sm" class="bl2-prompt-close" :aria-label="closeLabel" :disabled="disabled || busy" @click="emit('close')"><X :size="15" :stroke-width="1.75" aria-hidden="true" /></BlButton>
    <slot />
    <div v-if="chip || primaryLabel || secondaryLabel || dismissLabel" class="bl2-prompt-actions">
      <span v-if="chip" class="bl2-prompt-chip">{{ chip }}</span>
      <BlButton v-if="dismissLabel" variant="quiet" size="sm" :disabled="disabled || busy" @click="emit('dismiss')">{{ dismissLabel }}</BlButton>
      <BlButton v-if="secondaryLabel" variant="quiet" size="sm" :disabled="disabled || busy" @click="emit('secondary')">{{ secondaryLabel }}</BlButton>
      <BlButton v-if="primaryLabel" variant="primary" size="sm" :busy="busy" :disabled="disabled" @click="emit('primary')">{{ primaryLabel }}</BlButton>
    </div>
    <span
      v-if="variant === 'first-run'"
      class="bl2-prompt-arrow"
      :style="arrowX === undefined ? undefined : { left: `${arrowX}px`, right: 'auto' }"
      aria-hidden="true"
    />
  </section>
</template>
