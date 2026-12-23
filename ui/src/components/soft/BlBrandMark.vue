<!-- 每个实例需要独立的 SVG defs ID，避免同页图标互相引用。 -->
<script setup lang="ts">
import { useId } from "vue";

const props = withDefaults(defineProps<{ tone?: "brass" | "accent"; size?: number }>(), { tone: "brass", size: 26 });
const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
const bgId = `bl2-ta-bg-${uid}`;
const glowId = `bl2-ta-glow-${uid}`;
const rimId = `bl2-ta-rim-${uid}`;
const lensLeftId = `bl2-ta-left-${uid}`;
const lensRightId = `bl2-ta-right-${uid}`;
const vesicaId = `bl2-ta-vesica-${uid}`;
const clipLeftId = `bl2-ta-clip-${uid}`;
</script>
<template>
  <span
    class="bl2-brand-mark"
    :data-tone="tone"
    :style="{ width: `${props.size}px`, height: `${props.size}px`, borderRadius: `${Math.round(props.size * 0.27)}px` }"
    aria-hidden="true"
  >
    <svg viewBox="12 12 232 232" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient :id="bgId" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1E253D" />
          <stop offset="55%" stop-color="#111626" />
          <stop offset="100%" stop-color="#090C16" />
        </linearGradient>
        <radialGradient :id="glowId" cx="50%" cy="14%" r="68%">
          <stop offset="0%" stop-color="#7695FF" stop-opacity="0.24" />
          <stop offset="100%" stop-color="#7695FF" stop-opacity="0" />
        </radialGradient>
        <linearGradient :id="rimId" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#E2EBFF" stop-opacity="0.3" />
          <stop offset="50%" stop-color="#E2EBFF" stop-opacity="0.06" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0.5" />
        </linearGradient>
        <linearGradient :id="lensLeftId" x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0%" stop-color="#FFFFFF" />
          <stop offset="60%" stop-color="#DCE6F9" />
          <stop offset="100%" stop-color="#A6B8DD" />
        </linearGradient>
        <linearGradient :id="lensRightId" x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0%" stop-color="#FFD67C" />
          <stop offset="55%" stop-color="#E59A2B" />
          <stop offset="100%" stop-color="#AF5E12" />
        </linearGradient>
        <linearGradient :id="vesicaId" x1="0.5" y1="0" x2="0.5" y2="1">
          <stop offset="0%" stop-color="#FFF5D6" />
          <stop offset="50%" stop-color="#FFA95B" />
          <stop offset="100%" stop-color="#E25638" />
        </linearGradient>
        <clipPath :id="clipLeftId">
          <circle cx="101" cy="116" r="56" />
        </clipPath>
      </defs>
      <rect x="12" y="12" width="232" height="232" rx="54" :fill="`url(#${bgId})`" />
      <rect x="12" y="12" width="232" height="232" rx="54" :fill="`url(#${glowId})`" />
      <rect x="13" y="13" width="230" height="230" rx="53" fill="none" :stroke="`url(#${rimId})`" stroke-width="2" />
      <circle cx="128" cy="128" r="88" fill="none" stroke="#FFFFFF" stroke-opacity="0.09" stroke-width="1.5" />
      <circle cx="155" cy="149" r="56" fill="#000000" fill-opacity="0.48" />
      <circle cx="101" cy="125" r="56" fill="#000000" fill-opacity="0.48" />
      <circle cx="155" cy="140" r="56" :fill="`url(#${lensRightId})`" />
      <circle cx="155" cy="140" r="54.5" fill="none" stroke="#FFECB8" stroke-opacity="0.58" stroke-width="2" />
      <circle cx="101" cy="116" r="56" :fill="`url(#${lensLeftId})`" />
      <g :clip-path="`url(#${clipLeftId})`">
        <circle cx="155" cy="140" r="56" :fill="`url(#${vesicaId})`" />
        <circle cx="155" cy="140" r="54.5" fill="none" stroke="#FFF4DB" stroke-opacity="0.72" stroke-width="2" />
      </g>
      <circle cx="101" cy="116" r="54.5" fill="none" stroke="#FFFFFF" stroke-opacity="0.9" stroke-width="2" />
      <path d="M128 111 C129.8 121 134 125.2 144 128 C134 130.8 129.8 135 128 145 C126.2 135 122 130.8 112 128 C122 125.2 126.2 121 128 111 Z" fill="#111626" />
    </svg>
  </span>
</template>
<style scoped>
.bl2-brand-mark {
  display: inline-block;
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgb(9 12 22 / 42%);
}
.bl2-brand-mark svg {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
