<script setup lang="ts">
import { RadioGroupItem } from "reka-ui";
import { Check, ChevronRight } from "@lucide/vue";
withDefaults(defineProps<{
  label: string;
  hint?: string;
  selected?: boolean;
  disabled?: boolean;
  kind?: "button" | "radio";
  value?: string;
  availability?: "available" | "needs-service" | "unavailable";
  badge?: string;
  actionLabel?: string;
  inline?: boolean;
}>(), { kind: "button", availability: "available", value: "", inline: false });
const emit = defineEmits<{ activate: [] }>();
</script>
<template>
  <RadioGroupItem
    v-if="kind === 'radio'"
    :value="value"
    :disabled="disabled || availability === 'unavailable'"
    class="bl2-menu-row"
    :data-availability="availability"
    @click="emit('activate')"
  >
    <span class="bl2-menu-row-copy">
      <span>{{ label }}</span>
      <small
        v-if="hint"
      >{{ hint }}</small>
    </span>
    <Check
      class="bl2-menu-row-check"
      :size="16"
      :stroke-width="1.75"
      aria-hidden="true"
    />
  </RadioGroupItem>
  <button
    v-else
    type="button"
    class="bl2-menu-row"
    :class="{ 'is-selected': selected, 'is-inline': inline }"
    :data-availability="availability"
    :disabled="disabled || availability === 'unavailable'"
    :aria-pressed="selected"
    @click="emit('activate')"
  >
    <span class="bl2-menu-row-copy">
      <template v-if="inline">
        <span class="bl2-menu-row-label">{{ label }}</span>
        <span
          v-if="hint"
          class="bl2-menu-row-value"
        >{{ hint }}</span>
      </template>
      <template v-else>
        <span>{{ label }}</span>
        <small
          v-if="hint"
        >{{ hint }}</small>
      </template>
    </span>
    <span
      v-if="badge"
      class="bl2-menu-row-badge"
    >{{ badge }}</span>
    <span
      v-if="actionLabel"
      class="bl2-menu-row-action"
    >
      {{ actionLabel }}
      <ChevronRight
        :size="16"
        :stroke-width="1.75"
        aria-hidden="true"
      />
    </span>
    <slot name="trailing" />
    <ChevronRight
      v-if="inline && !actionLabel"
      class="bl2-menu-row-chevron"
      :size="16"
      :stroke-width="1.75"
      aria-hidden="true"
    />
  </button>
</template>
