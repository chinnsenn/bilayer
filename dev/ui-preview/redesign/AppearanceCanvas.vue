<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { SampleMode, SubtitleRole, SubtitleStyle } from "./types";
import { FONT_MAP, SUBTITLE_SAMPLES, SUBTITLE_SAMPLES_MAP } from "./types";

const props = defineProps<{
  primaryStyle: SubtitleStyle;
  secondaryStyle: SubtitleStyle;
  activeRole: SubtitleRole;
  sampleMode: SampleMode;
}>();

const emit = defineEmits<{
  "update:activeRole": [role: SubtitleRole];
  "update:sampleMode": [mode: SampleMode];
}>();

const stageEl = ref<HTMLElement | null>(null);
const stageWidth = ref(1280);
const REFERENCE_WIDTH = 1280;
const scale = computed(() => stageWidth.value / REFERENCE_WIDTH);

let observer: ResizeObserver | undefined;
function updateWidth(): void {
  if (stageEl.value) {
    stageWidth.value = stageEl.value.clientWidth;
  }
}

onMounted(() => {
  updateWidth();
  if (stageEl.value) {
    observer = new ResizeObserver(updateWidth);
    observer.observe(stageEl.value);
  }
});

onBeforeUnmount(() => {
  observer?.disconnect();
});

const currentSample = computed(() => SUBTITLE_SAMPLES_MAP[props.sampleMode]);

function hexToRgba(hex: string, opacityPercent: number): string {
  const clean = hex.replace("#", "");
  const num = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const alpha = Math.min(100, Math.max(0, opacityPercent)) / 100;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getLineStyle(style: SubtitleStyle, isPrimary: boolean) {
  // 保持连续浮点缩放，不设 10px 人工下限，描边不取整为 0，确保相邻微调产生连续差异
  const scaledFontSize = (style.fontSize * scale.value).toFixed(2);
  const scaledPaddingV = (4 * scale.value).toFixed(2);
  const scaledPaddingH = (12 * scale.value).toFixed(2);
  const scaledRadius = (4 * scale.value).toFixed(2);
  const scaledStrokeWidth = (style.strokeWidth * scale.value).toFixed(2);

  return {
    fontSize: `${scaledFontSize}px`,
    fontFamily: FONT_MAP[style.fontFamily],
    fontWeight: String(style.fontWeight),
    lineHeight: String(style.lineHeight),
    color: hexToRgba(style.textColor, style.textOpacity),
    backgroundColor: hexToRgba(style.backgroundColor, style.backgroundOpacity),
    WebkitTextStroke: style.strokeWidth > 0 ? `${scaledStrokeWidth}px ${style.strokeColor}` : "none",
    padding: `${scaledPaddingV}px ${scaledPaddingH}px`,
    borderRadius: `${scaledRadius}px`,
    maxWidth: `${style.maxWidth}%`,
    textAlign: "center" as const,
    whiteSpace: "pre-wrap" as const,
    wordBreak: "break-word" as const,
    boxShadow: "0 2px 4px rgba(0, 0, 0, 0.4)",
    outline: (isPrimary ? props.activeRole === "primary" : props.activeRole === "secondary")
      ? "2px solid var(--bl2-ref-amber, #e09c3b)"
      : "1px dashed rgba(255, 255, 255, 0.25)",
    outlineOffset: "3px",
  };
}

function selectRole(role: SubtitleRole): void {
  emit("update:activeRole", role);
}

function setSample(mode: SampleMode): void {
  emit("update:sampleMode", mode);
}
</script>

<template>
  <div class="grid gap-2">
    <!-- 顶栏：样本切换与指示 -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1.5 text-xs text-bl2-muted">
        <span class="font-bold text-bl2-fg">画板：16:9 标准参考</span>
        <span>·</span>
        <span>点击字幕切换编辑目标</span>
      </div>
      <div class="flex items-center gap-1">
        <button
          v-for="s in SUBTITLE_SAMPLES"
          :key="s.mode"
          type="button"
          class="rounded-bl2-sm px-2 py-0.5 text-xs transition-colors"
          :class="sampleMode === s.mode
            ? 'bg-bl2-action-fg text-bl2-action-on font-bold shadow-sm'
            : 'bg-bl2-surface text-bl2-muted hover:text-bl2-fg border border-bl2-control-border'"
          :title="s.description"
          @click="setSample(s.mode)"
        >
          {{ s.label }}
        </button>
      </div>
    </div>

    <!-- 16:9 画板本体 -->
    <div
      ref="stageEl"
      class="relative w-full aspect-video overflow-hidden rounded-bl2-lg select-none ring-1 ring-bl2-rule"
      style="aspect-ratio: 16 / 9; background: linear-gradient(150deg, #09131d 0%, #152433 100%);"
      role="region"
      aria-label="双语字幕 16:9 预览画板"
    >
      <!-- 画面背景模拟视频暗场网格 -->
      <div
        class="pointer-events-none absolute inset-0 opacity-15"
        style="background-image: radial-gradient(#64748b 1px, transparent 1px); background-size: 24px 24px;"
      />

      <!-- 右上角状态胶囊 -->
      <div class="pointer-events-none absolute right-2.5 top-2.5 flex items-center gap-2">
        <span class="rounded-full bg-black/60 px-2.5 py-0.5 text-[11px] font-mono text-zinc-300">
          16:9 · {{ Math.round(stageWidth) }}px
        </span>
      </div>

      <!-- 第一字幕行容器 -->
      <div
        class="absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 justify-center transition-all duration-75"
        :style="{ top: `${primaryStyle.centerY}%`, width: '100%' }"
      >
        <div
          role="button"
          tabindex="0"
          :aria-pressed="activeRole === 'primary'"
          aria-label="第一字幕（原文），点击开始编辑"
          class="relative cursor-pointer transition-transform hover:scale-[1.01]"
          :style="getLineStyle(primaryStyle, true)"
          @click="selectRole('primary')"
          @keydown.enter.space="selectRole('primary')"
        >
          <!-- 角色标签标识 -->
          <span
            v-if="activeRole === 'primary'"
            class="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 rounded px-1.5 py-0.2"
            :style="{ background: 'var(--bl2-ref-amber, #e09c3b)', fontSize: '10px', color: '#fff', fontWeight: 'bold' }"
          >
            第一字幕（正在编辑）
          </span>

          <!-- 文本或原生注音渲染：采用标准 HTML ruby 排版，保证注音在上且自然换行 -->
          <template v-if="sampleMode === 'ruby' && currentSample.primaryRuby">
            <span class="ruby-container inline leading-relaxed">
              <template v-for="(seg, idx) in currentSample.primaryRuby" :key="idx">
                <ruby v-if="seg.ruby">{{ seg.text }}<rt>{{ seg.ruby }}</rt></ruby>
                <template v-else>{{ seg.text }}</template>
              </template>
            </span>
          </template>
          <template v-else>
            {{ currentSample.primaryText }}
          </template>
        </div>
      </div>

      <!-- 第二字幕行容器 -->
      <div
        class="absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 justify-center transition-all duration-75"
        :style="{ top: `${secondaryStyle.centerY}%`, width: '100%' }"
      >
        <div
          role="button"
          tabindex="0"
          :aria-pressed="activeRole === 'secondary'"
          aria-label="第二字幕（译文），点击开始编辑"
          class="relative cursor-pointer transition-transform hover:scale-[1.01]"
          :style="getLineStyle(secondaryStyle, false)"
          @click="selectRole('secondary')"
          @keydown.enter.space="selectRole('secondary')"
        >
          <!-- 角色标签标识 -->
          <span
            v-if="activeRole === 'secondary'"
            class="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 rounded px-1.5 py-0.2"
            :style="{ background: 'var(--bl2-ref-amber, #e09c3b)', fontSize: '10px', color: '#1b1207', fontWeight: 'bold' }"
          >
            第二字幕（正在编辑）
          </span>

          {{ currentSample.secondaryText }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ruby-container ruby {
  ruby-position: over;
  ruby-align: center;
}
.ruby-container rt {
  font-size: 0.6em;
  opacity: 0.85;
  line-height: 1;
}
</style>
