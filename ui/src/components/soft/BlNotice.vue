<script setup lang="ts">
import { computed } from "vue";
import { Check, CircleAlert, Clock, Info, TriangleAlert } from "@lucide/vue";
const props = withDefaults(
  defineProps<{
    state: "idle" | "running" | "success" | "warning" | "error" | "empty";
    message: string;
    announce?: boolean;
    compact?: boolean;
  }>(),
  { announce: true, compact: false },
);
const role = computed(() => props.announce ? "status" : undefined);
const live = computed(() => props.announce ? "polite" : undefined);
</script>
<template>
  <div
    class="bl2-notice"
    :class="{ 'is-compact': compact }"
    data-bl2-part="notice"
    :data-state="state"
  >
    <Check v-if="state === 'success'" class="bl2-notice-icon" :size="16" :stroke-width="1.75" aria-hidden="true" />
    <CircleAlert v-else-if="state === 'error'" class="bl2-notice-icon" :size="16" :stroke-width="1.75" aria-hidden="true" />
    <TriangleAlert v-else-if="state === 'warning'" class="bl2-notice-icon" :size="16" :stroke-width="1.75" aria-hidden="true" />
    <Clock v-else-if="state === 'running'" class="bl2-notice-icon" :size="16" :stroke-width="1.75" aria-hidden="true" />
    <Info v-else-if="state === 'idle'" class="bl2-notice-icon" :size="16" :stroke-width="1.75" aria-hidden="true" />
    <p class="bl2-notice-message" :role="role" :aria-live="live" :aria-atomic="role ? true : undefined">{{ message }}</p>
    <div v-if="$slots.action" class="bl2-notice-action"><slot name="action" /></div>
  </div>
</template>
