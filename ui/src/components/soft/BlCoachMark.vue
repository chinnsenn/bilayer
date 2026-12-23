<script setup lang="ts">
import { computed, useId } from 'vue';
import BlButton from './BlButton.vue';
const props = defineProps<{
  message: string; step: string; nextLabel: string; skipLabel: string; title?: string; disabled?: boolean;
  target: { x: number; y: number; width: number; height: number };
  tip: { x: number; y: number };
}>();
const emit = defineEmits<{ next: []; skip: [] }>();
const maskId = useId();
const textId = useId();
const titleId = useId();
/* 标题存在时它承担可访问名，正文退为描述；没有标题（播放器 K1-K5）仍由正文命名 */
const labelId = computed(() => (props.title ? titleId : textId));
const describedBy = computed(() => (props.title ? textId : undefined));
/* DESIGN：挖孔是目标外扩 4px，2px Coral 环落在同一矩形上 */
const cutout = computed(() => ({
  x: props.target.x - 4,
  y: props.target.y - 4,
  width: props.target.width + 8,
  height: props.target.height + 8,
}));
</script>
<template>
  <div class="bl2-coach-layer">
    <svg class="bl2-coach-scrim" width="100%" height="100%" aria-hidden="true"><defs><mask :id="maskId"><rect width="100%" height="100%" fill="white" /><rect :x="cutout.x" :y="cutout.y" :width="cutout.width" :height="cutout.height" rx="10" fill="black" /></mask></defs><rect width="100%" height="100%" fill="var(--bl2-scrim)" :mask="`url(#${maskId})`" /></svg>
    <div class="bl2-coach-ring" :style="{ left: `${cutout.x}px`, top: `${cutout.y}px`, width: `${cutout.width}px`, height: `${cutout.height}px` }" aria-hidden="true" />
    <aside class="bl2-coach" :style="{ left: `${tip.x}px`, top: `${tip.y}px` }" :aria-labelledby="labelId" :aria-describedby="describedBy"><h2 v-if="title" :id="titleId" class="bl2-coach-title">{{ title }}</h2><p :id="textId">{{ message }}</p><footer><span class="bl2-coach-step" aria-live="polite" aria-atomic="true">{{ step }}</span><span class="bl2-coach-actions"><BlButton variant="quiet" size="sm" :disabled="disabled" @click="emit('skip')">{{ skipLabel }}</BlButton><BlButton variant="primary" size="sm" :disabled="disabled" @click="emit('next')">{{ nextLabel }}</BlButton></span></footer></aside>
  </div>
</template>
