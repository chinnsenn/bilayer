<script setup lang="ts">
import { computed, ref } from "vue";
import { useSegmentedIndicator } from "../lib/useSegmentedIndicator";
import type { SiteCopy } from "../content/copy";

const props = defineProps<{ copy: SiteCopy["theater"] }>();

type Mode = "bilingual" | "furigana" | "glossary";
type JaContext = "casual" | "formal";

const mode = ref<Mode>("bilingual");
const swapped = ref(false);
const jaContext = ref<JaContext>("casual");
const fontSize = ref(24);
const bottomPct = ref(11);
const glossaryOpen = ref(false);
const dragging = ref(false);
const stageRef = ref<HTMLElement | null>(null);
const modeGroupRef = ref<HTMLElement | null>(null);
const contextGroupRef = ref<HTMLElement | null>(null);

const {
  indicatorStyle: modeIndicatorStyle,
  indicatorReady: modeIndicatorReady,
  hasIndicator: modeHasIndicator,
} = useSegmentedIndicator(modeGroupRef, [mode, () => props.copy]);

const {
  indicatorStyle: contextIndicatorStyle,
  indicatorReady: contextIndicatorReady,
  hasIndicator: contextHasIndicator,
} = useSegmentedIndicator(contextGroupRef, [mode, jaContext, () => props.copy]);

let dragPointerId: number | null = null;
let dragStartY = 0;
let dragStartBottom = 11;

const clampedStyle = computed(() => ({
  bottom: `${bottomPct.value}%`,
  fontSize: `clamp(14px, ${(fontSize.value / 9.8).toFixed(2)}vw, ${fontSize.value}px)`,
}));

const sliderFillStyle = computed(() => ({
  "--pct": `${(((fontSize.value - 18) / (32 - 18)) * 100).toFixed(1)}%`,
}));

function setMode(next: Mode) {
  mode.value = next;
  glossaryOpen.value = next === "glossary";
}

function resetAppearance() {
  fontSize.value = 24;
  bottomPct.value = 11;
  swapped.value = false;
}

function clampBottom(val: number): number {
  return Math.round(Math.min(58, Math.max(5, val)));
}

function onPointerDown(event: PointerEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("button")) return;
  dragPointerId = event.pointerId;
  dragStartY = event.clientY;
  dragStartBottom = bottomPct.value;
  dragging.value = true;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent) {
  if (!dragging.value || event.pointerId !== dragPointerId || !stageRef.value) return;
  const height = stageRef.value.getBoundingClientRect().height;
  if (height <= 0) return;
  const deltaPct = ((dragStartY - event.clientY) / height) * 100;
  bottomPct.value = clampBottom(dragStartBottom + deltaPct);
}

function onPointerUp(event: PointerEvent) {
  if (event.pointerId !== dragPointerId) return;
  dragging.value = false;
  dragPointerId = null;
}

function onKeyDown(event: KeyboardEvent) {
  const step = event.shiftKey ? 5 : 1;
  if (event.key === "ArrowUp") {
    event.preventDefault();
    bottomPct.value = clampBottom(bottomPct.value + step);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    bottomPct.value = clampBottom(bottomPct.value - step);
  }
}
</script>

<template>
  <div class="panel-card theater-card">
    <div class="theater-card-head">
      <div
        ref="modeGroupRef"
        class="segmented"
        :class="{ 'has-indicator': modeHasIndicator, 'is-indicator-ready': modeIndicatorReady }"
        role="tablist"
        :aria-label="copy.ariaLabel"
      >
        <span class="segmented-indicator" aria-hidden="true" :style="modeIndicatorStyle" />
        <button
          class="segmented-item"
          type="button"
          role="tab"
          :data-label="copy.modeBilingual"
          :aria-selected="mode === 'bilingual'"
          @click="setMode('bilingual')"
        >
          {{ copy.modeBilingual }}
        </button>
        <button
          class="segmented-item"
          type="button"
          role="tab"
          :data-label="copy.modeFurigana"
          :aria-selected="mode === 'furigana'"
          @click="setMode('furigana')"
        >
          {{ copy.modeFurigana }}
        </button>
        <button
          class="segmented-item"
          type="button"
          role="tab"
          :data-label="copy.modeGlossary"
          :aria-selected="mode === 'glossary'"
          @click="setMode('glossary')"
        >
          {{ copy.modeGlossary }}
        </button>
      </div>

      <span class="theater-telemetry">1280×720 · POS <span class="theater-pos-num">{{ bottomPct }}</span>% · SIZE {{ fontSize }}PX</span>
    </div>

    <div class="theater-stage-pad">
      <div
        ref="stageRef"
        class="theater-frame"
        role="region"
        :aria-label="copy.ariaLabel"
      >
        <svg class="theater-scenery" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <linearGradient id="sky-grad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#1d2c47" />
              <stop offset="52%" stop-color="#121c2f" />
              <stop offset="100%" stop-color="#090d16" />
            </linearGradient>
            <radialGradient id="lamp-warm" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#ffd58c" stop-opacity="0.72" />
              <stop offset="45%" stop-color="#e59a2b" stop-opacity="0.22" />
              <stop offset="100%" stop-color="#e59a2b" stop-opacity="0" />
            </radialGradient>
            <radialGradient id="lamp-cool" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#b4cff7" stop-opacity="0.5" />
              <stop offset="100%" stop-color="#7695ff" stop-opacity="0" />
            </radialGradient>
          </defs>
          <rect width="1280" height="720" fill="url(#sky-grad)" />
          <rect x="0" y="388" width="1280" height="332" fill="#0b111c" opacity="0.9" />
          <rect x="70" y="290" width="96" height="160" fill="#101827" />
          <rect x="190" y="240" width="130" height="210" fill="#0d1523" />
          <rect x="355" y="310" width="84" height="140" fill="#111a2b" />
          <rect x="820" y="265" width="110" height="185" fill="#0f1726" />
          <rect x="960" y="218" width="142" height="232" fill="#0d1421" />
          <rect x="1130" y="296" width="98" height="154" fill="#111a2a" />
          <circle cx="256" cy="285" r="145" fill="url(#lamp-cool)" />
          <circle cx="980" cy="298" r="190" fill="url(#lamp-warm)" />
          <circle cx="640" cy="406" r="110" fill="url(#lamp-warm)" opacity="0.55" />
          <circle cx="482" cy="396" r="8" fill="#ffd67c" opacity="0.65" />
          <circle cx="540" cy="392" r="5" fill="#e2ebff" opacity="0.55" />
          <circle cx="728" cy="390" r="6" fill="#ffd67c" opacity="0.7" />
          <circle cx="788" cy="400" r="9" fill="#f4935c" opacity="0.45" />
          <circle cx="310" cy="368" r="5" fill="#dce6f9" opacity="0.45" />
          <line x1="0" y1="430" x2="1280" y2="430" stroke="#9eb8dc" stroke-opacity="0.14" stroke-width="2" />
          <rect x="0" y="430" width="1280" height="10" fill="#090e17" />
          <g stroke="#dce6f9" stroke-opacity="0.11" stroke-width="1.2">
            <line x1="180" y1="60" x2="145" y2="210" />
            <line x1="420" y1="120" x2="392" y2="250" />
            <line x1="690" y1="40" x2="660" y2="180" />
            <line x1="910" y1="90" x2="875" y2="240" />
            <line x1="1080" y1="140" x2="1050" y2="275" />
          </g>
          <circle cx="640" cy="336" r="248" fill="none" stroke="#dce6f9" stroke-opacity="0.06" stroke-width="1.5" />
          <circle cx="640" cy="336" r="184" fill="none" stroke="#ffd67c" stroke-opacity="0.06" stroke-width="1.5" />
        </svg>

        <div class="theater-vignette" />

        <Transition name="glossary-pop">
          <div
            v-if="mode === 'glossary' && glossaryOpen"
            class="panel-video-surface theater-glossary-card theater-glossary-card-desktop"
            :class="{ 'is-dimmed': bottomPct >= 38 }"
            role="region"
            aria-label="Glossary term preview"
          >
            <div class="theater-glossary-card-title">
              <span>{{ copy.glossaryCardTitle }}</span>
              <button type="button" class="theater-glossary-close" @click="glossaryOpen = false">
                {{ copy.glossaryClose }}
              </button>
            </div>
            <div class="theater-glossary-meta">{{ copy.glossaryCardSource }}</div>
            <div class="theater-glossary-pair">
              <span>{{ copy.glossaryTerm }}</span>
              <span>{{ copy.glossaryTermTranslated }}</span>
            </div>
            <div class="theater-glossary-fold">{{ copy.glossaryCardFold }}</div>
          </div>
        </Transition>

        <div
          class="theater-subtitles"
          :class="{ 'is-dragging': dragging }"
          :style="clampedStyle"
          role="slider"
          tabindex="0"
          :aria-label="copy.positionLabel"
          aria-valuemin="5"
          aria-valuemax="58"
          :aria-valuenow="bottomPct"
          :aria-valuetext="`${bottomPct}%`"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @keydown="onKeyDown"
        >
          <template v-if="mode === 'bilingual'">
            <p class="sub-line" :class="swapped ? 'sub-line-secondary' : 'sub-line-primary'">
              {{ swapped ? copy.secondaryZh : copy.primaryEn }}
            </p>
            <p class="sub-line" :class="swapped ? 'sub-line-primary' : 'sub-line-secondary'">
              {{ swapped ? copy.primaryEn : copy.secondaryZh }}
            </p>
          </template>

          <template v-else-if="mode === 'furigana'">
            <p class="sub-line sub-line-primary" lang="ja">
              <template v-if="jaContext === 'casual'">
                <ruby>今日<rt>きょう</rt></ruby>{{ copy.jaCasualSuffix }}
              </template>
              <template v-else>
                <ruby>今日<rt>こんにち</rt></ruby>{{ copy.jaFormalSuffix }}
              </template>
            </p>
            <p class="sub-line sub-line-secondary">
              {{ jaContext === "casual" ? copy.jaCasualZh : copy.jaFormalZh }}
            </p>
          </template>

          <template v-else>
            <p class="sub-line sub-line-primary">
              {{ copy.glossaryLineBefore }}<button type="button" class="glossary-token" @click="glossaryOpen = !glossaryOpen">{{ copy.glossaryTerm }}</button>{{ copy.glossaryLineAfter }}
            </p>
            <p class="sub-line sub-line-secondary">
              {{ copy.glossaryTranslated }}
            </p>
          </template>
        </div>
      </div>
    </div>

    <Transition name="glossary-pop">
      <div
        v-if="mode === 'glossary' && glossaryOpen"
        class="panel-video-surface theater-glossary-card theater-glossary-card-mobile"
        role="region"
        aria-label="Glossary term preview"
      >
        <div class="theater-glossary-card-title">
          <span>{{ copy.glossaryCardTitle }}</span>
          <button type="button" class="theater-glossary-close" @click="glossaryOpen = false">
            {{ copy.glossaryClose }}
          </button>
        </div>
        <div class="theater-glossary-meta">{{ copy.glossaryCardSource }}</div>
        <div class="theater-glossary-pair">
          <span>{{ copy.glossaryTerm }}</span>
          <span>{{ copy.glossaryTermTranslated }}</span>
        </div>
        <div class="theater-glossary-fold">{{ copy.glossaryCardFold }}</div>
      </div>
    </Transition>

    <div class="theater-card-foot">
      <span class="theater-hint">{{ mode === "glossary" ? copy.glossaryHint : copy.dragHint }}</span>

      <div class="theater-controls-right">
        <button
          v-if="mode === 'bilingual'"
          type="button"
          class="keycap-btn"
          :aria-pressed="swapped"
          @click="swapped = !swapped"
        >
          {{ copy.swapLines }}
        </button>

        <div
          v-if="mode === 'furigana'"
          ref="contextGroupRef"
          class="segmented"
          :class="{ 'has-indicator': contextHasIndicator, 'is-indicator-ready': contextIndicatorReady }"
          role="group"
          aria-label="Context"
        >
          <span class="segmented-indicator" aria-hidden="true" :style="contextIndicatorStyle" />
          <button
            type="button"
            class="segmented-item"
            :data-label="copy.contextCasual"
            :aria-pressed="jaContext === 'casual'"
            @click="jaContext = 'casual'"
          >
            {{ copy.contextCasual }}
          </button>
          <button
            type="button"
            class="segmented-item"
            :data-label="copy.contextFormal"
            :aria-pressed="jaContext === 'formal'"
            @click="jaContext = 'formal'"
          >
            {{ copy.contextFormal }}
          </button>
        </div>

        <label class="theater-size-control">
          <span>{{ copy.sizeLabel }}</span>
          <input
            v-model.number="fontSize"
            type="range"
            min="18"
            max="32"
            step="1"
            class="bl2-range"
            :style="sliderFillStyle"
            :aria-label="copy.sizeLabel"
          />
          <span class="theater-mono">{{ fontSize }}px</span>
        </label>

        <button type="button" class="keycap-btn" @click="resetAppearance">
          {{ copy.reset }}
        </button>
      </div>
    </div>
  </div>
</template>
