<script setup lang="ts">
import { nextTick, ref, type ComponentPublicInstance, type InputTypeHTMLAttribute } from "vue";
import BlButton from "./BlButton.vue";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{
  modelValue?: string;
  type?: InputTypeHTMLAttribute;
  disabled?: boolean;
  readonly?: boolean;
  showLabel?: string;
  hideLabel?: string;
  /** 可访问名；缺省跟随可见文字，用于“显示请求头值 1”这类只在读屏口径区分行号的按钮 */
  showAriaLabel?: string;
  hideAriaLabel?: string;
}>(), { modelValue: "", type: "text" });
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const input = ref<HTMLInputElement>();
const visibilityButton = ref<ComponentPublicInstance>();
const visible = ref(false);
function update(event: Event) { if (!props.disabled && !props.readonly && event.target instanceof HTMLInputElement) emit("update:modelValue", event.target.value); }
async function toggle() {
  const element = input.value;
  if (!element || props.disabled) return;
  const button = visibilityButton.value?.$el as HTMLElement | undefined;
  const activeElement = element.ownerDocument?.activeElement;
  const inputHadFocus = activeElement === element;
  const buttonHadFocus = button !== undefined && activeElement === button;
  const start = inputHadFocus ? element.selectionStart : null;
  const end = inputHadFocus ? element.selectionEnd : null;
  const direction = inputHadFocus ? element.selectionDirection : null;
  visible.value = !visible.value;
  await nextTick();
  // Chromium can rebuild the text editor on a type change; restore only the surface that had focus.
  element.getBoundingClientRect();
  if (inputHadFocus) {
    element.focus({ preventScroll: true });
    if (start !== null && end !== null) element.setSelectionRange(start, end, direction || undefined);
  } else if (buttonHadFocus) {
    button?.focus({ preventScroll: true });
  }
}
</script>
<template>
  <div data-bl2-part="input-wrap">
    <span class="bl2-input-face"><input ref="input" v-bind="$attrs" data-bl2-part="input" :value="modelValue" :type="type === 'password' && visible ? 'text' : type" :disabled="disabled" :readonly="readonly" @input="update" /></span>
    <BlButton ref="visibilityButton" v-if="type === 'password' && showLabel && hideLabel" variant="text" :disabled="disabled" :aria-label="visible ? (hideAriaLabel ?? hideLabel) : (showAriaLabel ?? showLabel)" :aria-pressed="visible" @pointerdown.prevent @click="toggle">{{ visible ? hideLabel : showLabel }}</BlButton>
  </div>
</template>
