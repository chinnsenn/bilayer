<script setup lang="ts">
import { ref, watch } from "vue";
import { formatNumericInput, parseNumericInput, type NumericRange } from "./numeric";

const props = defineProps<{
  modelValue: number;
  range: NumericRange;
  label: string;
  suffix?: string;
  precision?: number;
}>();
const emit = defineEmits<{ commit: [value: number] }>();

const text = ref(formatNumericInput(props.modelValue, props.range, props.precision));
const focused = ref(false);
let dirty = false;
let lastEmitted: number | null = null;

watch(() => props.modelValue, (value) => {
  if (value === lastEmitted) lastEmitted = null;
  // 没在输入时始终跟随；正在输入但未改动时也跟随，避免滑杆更新后失焦提交旧值
  if (!focused.value || !dirty) text.value = formatNumericInput(value, props.range, props.precision);
});

function onInput(event: Event): void {
  dirty = true;
  text.value = (event.target as HTMLInputElement).value;
}

function finish(): void {
  const value = parseNumericInput(text.value, props.range, props.precision);
  if (value === null) {
    text.value = formatNumericInput(props.modelValue, props.range, props.precision);
    return;
  }
  text.value = formatNumericInput(value, props.range, props.precision);
  if (value !== props.modelValue && value !== lastEmitted) {
    lastEmitted = value;
    emit("commit", value);
  }
}

function onFocus(): void {
  focused.value = true;
  dirty = false;
}

function onBlur(): void {
  focused.value = false;
  finish();
  dirty = false;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    text.value = formatNumericInput(props.modelValue, props.range, props.precision);
    dirty = false;
    return;
  }
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    const current = parseNumericInput(text.value, props.range, props.precision) ?? props.modelValue;
    const direction = event.key === "ArrowUp" ? 1 : -1;
    const value = Math.min(props.range.max, Math.max(props.range.min,
      current + direction * props.range.step));
    text.value = formatNumericInput(value, props.range, props.precision);
    dirty = true;
    finish();
    dirty = false;
    return;
  }
  if (event.key !== "Enter") return;
  event.preventDefault();
  finish();
  dirty = false;
}
</script>

<template>
  <span class="number-field" data-bl2-part="number-field">
    <input
      :value="text"
      type="text"
      inputmode="decimal"
      autocomplete="off"
      spellcheck="false"
      :aria-label="label"
      :aria-description="`${range.min}–${range.max}`"
      @input="onInput"
      @focus="onFocus"
      @blur="onBlur"
      :title="`${range.min}–${range.max}`"
      @keydown="onKeydown"
    />
    <span class="number-suffix" aria-hidden="true">{{ suffix ?? "" }}</span>
  </span>
</template>

<style scoped>
.number-field {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.number-field input {
  width: 62px;
  height: 36px;
  min-height: 36px;
  padding: 4px 8px;
  border: 1px solid var(--bl2-control-border);
  border-radius: var(--bl2-ref-radius-md);
  background-color: var(--bl2-secondary-control);
  background-image: none;
  box-shadow: inset 0 1px 2px rgb(15 28 46 / 6%);
  color: var(--bl2-fg);
  font-family: var(--bl2-font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-align: end;
  transition: border-color var(--bl2-duration) var(--bl2-ease), box-shadow var(--bl2-duration) var(--bl2-ease);
}

.number-field input:focus {
  border-color: var(--bl2-focus);
  box-shadow: var(--bl2-well-shadow), 0 0 0 2px color-mix(in srgb, var(--bl2-focus) 18%, transparent);
  outline: none;
}

.number-field input:focus-visible {
  border-color: var(--bl2-focus);
  box-shadow: var(--bl2-well-shadow), 0 0 0 2px color-mix(in srgb, var(--bl2-focus) 18%, transparent);
  outline: 2px solid var(--bl2-focus);
  outline-offset: 2px;
}

.number-suffix {
  flex: 0 0 auto;
  width: 2ch;
  color: var(--bl2-muted);
  font-family: var(--bl2-font-mono);
  font-size: 12px;
}
</style>
