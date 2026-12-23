<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import { loadSettings } from "@/lib/storage";
import { shouldShowGuidance } from "../../../extension/src/onboardingPolicy";
import { markGuidanceSeen } from "./settingsBridge";
import { SETTINGS_GUIDE_STEPS, type GuideError, type GuideStep } from "./shell";

const { t } = useTranslation();

/* ---- 自上而下顺序：我的语言 → AI 翻译 → 第二字幕默认；已完成欢迎页时跳过首步 ---- */
const TOP_TO_BOTTOM_TARGETS = [
  "[data-guide='my-language']",
  "[data-guide='ai-link']",
  "[data-guide='second-subtitle']",
] as const;

const ORDERED_GUIDE_STEPS: readonly GuideStep[] = TOP_TO_BOTTOM_TARGETS
  .map((selector) => SETTINGS_GUIDE_STEPS.find((step) => step.target === selector))
  .filter((step): step is GuideStep => Boolean(step));

const steps = ref<readonly GuideStep[]>(ORDERED_GUIDE_STEPS);
const guideState = ref<{ active: boolean; busy: boolean; step: number; error: GuideError | null }>({
  active: false,
  busy: false,
  step: 0,
  error: null,
});

const guideStep = computed(() => steps.value[guideState.value.step]);
const totalSteps = computed(() => steps.value.length);
const isLastStep = computed(() => guideState.value.step >= totalSteps.value - 1);
const guideTitle = computed(() => {
  const step = guideStep.value;
  return step ? t(step.titleKey, { defaultValue: step.titleFallback }) : "";
});
const guideMessage = computed(() => {
  const step = guideStep.value;
  return step ? t(step.messageKey, { defaultValue: step.messageFallback }) : "";
});
const guideProgress = computed(() => `${guideState.value.step + 1} / ${totalSteps.value}`);
/* 保存标记进行中动作词换成“正在保存…”（W017），其余最后一步是「完成」，前面是「下一步」 */
const guideNextLabel = computed(() => {
  if (guideState.value.busy) return t("settingsGuideSaving", { defaultValue: "正在保存…" });
  return isLastStep.value
    ? t("settingsGuideFinish", { defaultValue: "完成" })
    : t("settingsGuideNext", { defaultValue: "下一步" });
});
const guideError = computed(() => {
  if (guideState.value.error === "read") {
    return t("settingsGuideReadError", { defaultValue: "无法读取引导状态，未显示引导。" });
  }
  if (guideState.value.error === "save") {
    return t("settingsGuideSaveError", { defaultValue: "引导状态未能保存，下次仍会显示。" });
  }
  return "";
});

const maskId = useId();
const titleId = useId();
const textId = useId();

const layer = ref<HTMLElement | null>(null);
const errorToast = ref<HTMLElement | null>(null);
const target = ref({ x: 0, y: 0, width: 0, height: 0 });
const tip = ref({ x: 16, y: 16 });
const positioned = ref(false);
const GAP = 12;
const MARGIN = 16;
const anchor = shallowRef<HTMLElement | null>(null);
let returnFocus: HTMLElement | null = null;
let viewport: VisualViewport | null = null;
let frame: number | undefined;
let focusCard = false;
let alive = true;

const cutout = computed(() => ({
  x: target.value.x - 4,
  y: target.value.y - 4,
  width: target.value.width + 8,
  height: target.value.height + 8,
}));

async function openGuide(): Promise<void> {
  guideState.value = { ...guideState.value, busy: true, error: null };
  try {
    const stored = await loadSettings();
    if (!alive) return;
    const active = shouldShowGuidance(stored.guidance, "settingsSeen");
    const nextSteps = stored.onboardingCompleted
      ? ORDERED_GUIDE_STEPS.filter((step) => step.target !== "[data-guide='my-language']")
      : ORDERED_GUIDE_STEPS;
    steps.value = nextSteps.length > 0 ? nextSteps : ORDERED_GUIDE_STEPS;
    guideState.value = { active, busy: false, step: 0, error: null };
  } catch {
    if (!alive) return;
    guideState.value = { active: false, busy: false, step: 0, error: "read" };
  }
}

async function finishGuide(): Promise<void> {
  guideState.value = { ...guideState.value, busy: true, error: null };
  let saved = false;
  try {
    saved = await markGuidanceSeen("settingsSeen");
  } catch {
    saved = false;
  }
  if (!alive) return;
  if (!saved) {
    guideState.value = { ...guideState.value, busy: false, active: true, error: "save" };
    return;
  }
  guideState.value = { active: false, busy: false, step: 0, error: null };
}

async function runGuide(action: "open" | "prev" | "advance" | "skip" | "retry"): Promise<void> {
  if (guideState.value.busy) return;
  const previous = { ...guideState.value };
  const focused = document.activeElement;
  const hadFocus = layer.value?.contains(focused) || errorToast.value?.contains(focused);
  const keyboard = focused?.matches(":focus-visible") || layer.value?.closest("[data-keyboard]");

  if (action === "open") {
    await openGuide();
  } else if (action === "retry") {
    if (previous.error === "save") await finishGuide();
    else await openGuide();
  } else if (action === "skip") {
    await finishGuide();
  } else if (action === "prev") {
    if (previous.active && previous.step > 0) {
      guideState.value = { ...previous, step: previous.step - 1 };
    }
  } else if (action === "advance") {
    if (!previous.active) return;
    if (previous.step >= steps.value.length - 1) {
      await finishGuide();
    } else {
      guideState.value = { ...previous, step: previous.step + 1 };
    }
  }

  if (!alive) return;
  const next = guideState.value;
  if (next.busy) scheduleMeasure();
  if (!next.active) {
    anchor.value = null;
    positioned.value = false;
    focusCard = false;
    if (hadFocus) {
      await nextTick();
      if (!alive) return;
      const destination = errorToast.value?.querySelector<HTMLElement>("button") ?? returnFocus;
      destination?.focus({ preventScroll: true });
    }
    return;
  }

  if (!previous.active || previous.step !== next.step) {
    const activeStep = steps.value[next.step];
    const targetElement = activeStep ? document.querySelector<HTMLElement>(activeStep.target) : null;
    anchor.value = targetElement;
    if (targetElement) {
      const instant = !previous.active || keyboard || globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
      targetElement.scrollIntoView({ block: "center", inline: "nearest", behavior: instant ? "instant" : "smooth" });
      if (!previous.active) {
        returnFocus = focused instanceof HTMLElement && focused !== document.body && !hadFocus
          ? focused
          : targetElement.matches("button:not(:disabled)")
            ? targetElement
            : targetElement.querySelector<HTMLElement>("button:not(:disabled)");
      }
    }
  }
  focusCard ||= !previous.active || Boolean(hadFocus);
  scheduleMeasure();
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/* 水平夹在设置内容列与可见视口交集内，避免右侧目标（AI 翻译入口）把浮层顶出右边缘。 */
function measure(): void {
  frame = undefined;
  const targetElement = anchor.value;
  if (!guideState.value.active || !targetElement?.isConnected) return;
  const card = layer.value?.querySelector<HTMLElement>(".bl2-coach");
  if (!card) return;

  const viewportWidth = viewport?.width ?? globalThis.innerWidth;
  const viewportHeight = viewport?.height ?? globalThis.innerHeight;
  const left = (viewport?.offsetLeft ?? 0) + MARGIN;
  const top = (viewport?.offsetTop ?? 0) + MARGIN;
  const width = Math.max(0, viewportWidth - MARGIN * 2);
  const height = Math.max(0, viewportHeight - MARGIN * 2);
  const maxWidth = `${width}px`;
  const maxHeight = `${height}px`;
  if (card.style.maxWidth !== maxWidth) card.style.maxWidth = maxWidth;
  if (card.style.maxHeight !== maxHeight) card.style.maxHeight = maxHeight;
  const rect = targetElement.getBoundingClientRect();
  const cardWidth = card.offsetWidth;
  const cardHeight = card.offsetHeight;
  const column = targetElement.closest<HTMLElement>(".column, .page, main");
  const columnRect = column?.getBoundingClientRect();
  const boundLeft = columnRect ? Math.max(left, columnRect.left) : left;
  const boundRight = columnRect ? Math.min(left + width, columnRect.right) : left + width;
  const maxX = Math.max(boundLeft, boundRight - cardWidth);
  const maxY = top + height - cardHeight;
  const below = rect.bottom + GAP;
  const above = rect.top - GAP - cardHeight;
  const x = clamp(rect.left, boundLeft, maxX);
  const y = below <= maxY
    ? below
    : above >= top
      ? above
      : clamp(below, top, maxY);

  if (target.value.x !== rect.left || target.value.y !== rect.top || target.value.width !== rect.width || target.value.height !== rect.height) {
    target.value = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  }
  if (tip.value.x !== x || tip.value.y !== y) tip.value = { x, y };
  positioned.value = true;
  if (focusCard) {
    focusCard = false;
    void nextTick(() => {
      if (alive && guideState.value.active) {
        card.querySelector<HTMLElement>(".bl2-coach-actions button:last-child")?.focus({ preventScroll: true });
      }
    });
  }
}

function scheduleMeasure(): void {
  if (guideState.value.active && frame === undefined) frame = globalThis.requestAnimationFrame(measure);
}

onMounted(() => {
  viewport = globalThis.visualViewport ?? null;
  globalThis.addEventListener("resize", scheduleMeasure);
  globalThis.addEventListener("scroll", scheduleMeasure, { capture: true, passive: true });
  viewport?.addEventListener("resize", scheduleMeasure);
  viewport?.addEventListener("scroll", scheduleMeasure);
  void runGuide("open");
});
onBeforeUnmount(() => {
  alive = false;
  if (frame !== undefined) globalThis.cancelAnimationFrame(frame);
  globalThis.removeEventListener("resize", scheduleMeasure);
  globalThis.removeEventListener("scroll", scheduleMeasure, true);
  viewport?.removeEventListener("resize", scheduleMeasure);
  viewport?.removeEventListener("scroll", scheduleMeasure);
});
</script>

<template>
  <!-- 引导层固定到视口：复用 .bl2-coach-* 展示原语，支持上一步与末步隐藏跳过 -->
  <div
    v-if="guideState.active && anchor"
    ref="layer"
    class="guide-layer"
    :class="{ 'is-positioning': !positioned }"
    @keydown.esc.stop.prevent="runGuide('skip')"
  >
    <div class="bl2-coach-layer">
      <svg class="bl2-coach-scrim" width="100%" height="100%" aria-hidden="true">
        <defs>
          <mask :id="maskId">
            <rect width="100%" height="100%" fill="white" />
            <rect :x="cutout.x" :y="cutout.y" :width="cutout.width" :height="cutout.height" rx="10" fill="black" />
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="var(--bl2-scrim)" :mask="`url(#${maskId})`" />
      </svg>
      <div
        class="bl2-coach-ring"
        :style="{ left: `${cutout.x}px`, top: `${cutout.y}px`, width: `${cutout.width}px`, height: `${cutout.height}px` }"
        aria-hidden="true"
      />
      <aside
        class="bl2-coach"
        :style="{ left: `${tip.x}px`, top: `${tip.y}px` }"
        :aria-labelledby="titleId"
        :aria-describedby="textId"
      >
        <h2 :id="titleId" class="bl2-coach-title">{{ guideTitle }}</h2>
        <p :id="textId">{{ guideMessage }}</p>
        <footer>
          <span class="bl2-coach-step" aria-live="polite" aria-atomic="true">{{ guideProgress }}</span>
          <span class="bl2-coach-actions">
            <BlButton
              v-if="guideState.step > 0"
              variant="quiet"
              size="sm"
              :disabled="guideState.busy"
              @click="runGuide('prev')"
            >
              {{ t("settingsGuidePrev", { defaultValue: "上一步" }) }}
            </BlButton>
            <BlButton
              v-if="!isLastStep"
              variant="quiet"
              size="sm"
              :disabled="guideState.busy"
              @click="runGuide('skip')"
            >
              {{ t("settingsGuideSkip", { defaultValue: "跳过" }) }}
            </BlButton>
            <BlButton
              variant="primary"
              size="sm"
              :disabled="guideState.busy"
              @click="runGuide('advance')"
            >
              {{ guideNextLabel }}
            </BlButton>
          </span>
        </footer>
      </aside>
    </div>
  </div>

  <!-- 引导标记保存失败：固定右下如实报错并提供重试，未成功前不宣称记住（W018） -->
  <div v-if="guideState.error" ref="errorToast" class="guide-toast settings-toast">
    <p class="settings-toast-message" role="alert">{{ guideError }}</p>
    <BlButton class="settings-toast-action" variant="text" @click="runGuide('retry')">
      {{ t("settingsGuideRetry", { defaultValue: "重试" }) }}
    </BlButton>
  </div>
</template>

<style scoped>
.guide-toast {
  z-index: 110;
  color: var(--bl2-ref-error-dark);
}

.guide-layer.is-positioning {
  visibility: hidden;
}

.guide-layer :deep(.bl2-coach) {
  overflow: auto;
}

/* 引导是非模态提示：蒙版与环不接管指针，页面仍可点击（与原型的 pointer-events:none 一致） */
.guide-layer {
  pointer-events: none;
  position: fixed;
  z-index: 100;
  inset: 0;
}
</style>
