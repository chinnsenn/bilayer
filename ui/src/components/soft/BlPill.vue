<script setup lang="ts">
import { Check, Ellipsis, Info, TriangleAlert, X } from "@lucide/vue";
import BlButton from "./BlButton.vue";
withDefaults(defineProps<{
  text: string;
  state?: "default" | "error" | "success" | "warning";
  actionLabel?: string;
  actionLabelShort?: string;
  secondaryLabel?: string;
  secondaryLabelShort?: string;
  tertiaryLabel?: string;
  tertiaryLabelShort?: string;
  closeLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  announce?: boolean;
}>(), { state: "default", announce: true });
const emit = defineEmits<{ action: []; secondary: []; tertiary: []; close: [] }>();
</script>
<template>
  <div class="bl2-pill" :data-state="state">
    <span class="bl2-pill-icon" aria-hidden="true">
      <TriangleAlert v-if="state === 'error'" :size="15" :stroke-width="1.75" />
      <Ellipsis v-else-if="state === 'warning'" :size="15" :stroke-width="1.75" />
      <Check v-else-if="state === 'success'" :size="15" :stroke-width="1.75" />
      <Info v-else :size="15" :stroke-width="1.75" />
    </span>
    <strong class="bl2-pill-message" :role="announce ? 'status' : undefined" :aria-live="announce ? 'polite' : undefined" aria-atomic="true">{{ text }}</strong>
    <span v-if="actionLabel || secondaryLabel || tertiaryLabel" class="bl2-pill-actions">
      <BlButton v-if="actionLabel" variant="text" :disabled="disabled" :busy="busy" @click="emit('action')"><span class="bl2-pill-label">{{ actionLabel }}</span><span class="bl2-pill-label-short">{{ actionLabelShort ?? actionLabel }}</span></BlButton>
      <BlButton v-if="secondaryLabel" variant="text" :disabled="disabled" :busy="busy" @click="emit('secondary')"><span class="bl2-pill-label">{{ secondaryLabel }}</span><span class="bl2-pill-label-short">{{ secondaryLabelShort ?? secondaryLabel }}</span></BlButton>
      <BlButton v-if="tertiaryLabel" variant="text" :disabled="disabled" :busy="busy" @click="emit('tertiary')"><span class="bl2-pill-label">{{ tertiaryLabel }}</span><span class="bl2-pill-label-short">{{ tertiaryLabelShort ?? tertiaryLabel }}</span></BlButton>
    </span>
    <BlButton
      v-if="closeLabel"
      variant="quiet"
      size="sm"
      class="bl2-pill-close"
      :aria-label="closeLabel"
      :disabled="disabled || busy"
      @click="emit('close')"
    >
      <X :size="14" :stroke-width="1.75" aria-hidden="true" />
    </BlButton>
  </div>
</template>
