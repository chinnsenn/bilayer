<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { RadioGroupRoot, RadioGroupItem, RadioGroupIndicator, type RadioGroupRootProps } from "reka-ui";
defineOptions({ inheritAttrs: false });
const props = defineProps<Omit<RadioGroupRootProps, "modelValue" | "defaultValue"> & { modelValue?: string; options: readonly { value: string; label: string; disabled?: boolean }[] }>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
function update(value: unknown) { if (!props.disabled && typeof value === "string") emit("update:modelValue", value); }

/* 键帽是独立图层：只在真实 DOM 里测量选中面，滑动与宽度变化交给 translate/width 过渡。 */
const rootEl = ref<{ $el?: unknown } | Element | null>(null);
const ready = ref(false);
const box = reactive({ x: 0, y: 0, width: 0, height: 0 });
const thumbStyle = computed(() => ({
  translate: `${box.x}px ${box.y}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
}));
let observer: ResizeObserver | null = null;

function resolveRoot(): Element | null {
  const value = rootEl.value;
  if (value instanceof Element) return value;
  const element = (value as { $el?: unknown } | null)?.$el;
  return element instanceof Element ? element : null;
}

function measure(): void {
  const root = resolveRoot();
  if (!root) return;
  const face = root.querySelector<HTMLElement>('[data-state="checked"] .bl2-segment-face');
  if (!face) {
    ready.value = false;
    return;
  }
  /* 分段项自身是定位元素，offsetLeft 只到按钮；用根矩形求差并按 offset 尺寸还原本地 CSS 像素，避免 zoom/scale 下二次放大。 */
  const rootRect = root.getBoundingClientRect();
  const faceRect = face.getBoundingClientRect();
  const layoutWidth = typeof (root as Partial<HTMLElement>).offsetWidth === "number" ? (root as HTMLElement).offsetWidth : 0;
  const layoutHeight = typeof (root as Partial<HTMLElement>).offsetHeight === "number" ? (root as HTMLElement).offsetHeight : 0;
  const scaleX = layoutWidth > 0 && rootRect.width > 0 ? rootRect.width / layoutWidth : 1;
  const scaleY = layoutHeight > 0 && rootRect.height > 0 ? rootRect.height / layoutHeight : 1;
  box.x = (faceRect.left - rootRect.left) / scaleX;
  box.y = (faceRect.top - rootRect.top) / scaleY;
  box.width = faceRect.width / scaleX;
  box.height = faceRect.height / scaleY;
  ready.value = true;
}

watch(() => props.modelValue, measure, { flush: "post" });
watch(() => props.options, measure, { deep: true, flush: "post" });

onMounted(() => {
  measure();
  const root = resolveRoot();
  if (!root || typeof ResizeObserver === "undefined") return;
  observer = new ResizeObserver(measure);
  observer.observe(root);
  document.fonts?.ready?.then(measure).catch(() => {});
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});
</script>
<template>
  <RadioGroupRoot ref="rootEl" v-bind="$attrs" :as="as" :as-child="asChild" :model-value="modelValue" :disabled="disabled" :name="name" :required="required" :dir="dir" :loop="loop" :orientation="orientation || 'horizontal'" data-bl2-part="segmented" :data-sliding="ready ? 'true' : undefined" @update:model-value="update">
    <span v-if="ready" class="bl2-segment-thumb" aria-hidden="true" :style="thumbStyle" />
    <RadioGroupItem v-for="option in options" :key="option.value" :value="option.value" :disabled="option.disabled" data-bl2-part="segment"><span class="bl2-segment-face">{{ option.label }}<RadioGroupIndicator class="bl2-sr-only" aria-hidden="true">✓</RadioGroupIndicator></span></RadioGroupItem>
  </RadioGroupRoot>
</template>
