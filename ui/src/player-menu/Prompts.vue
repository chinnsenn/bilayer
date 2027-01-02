<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import { coachProgress } from "./guidance";
import type { PromptAction, PromptCoachStep, PromptView } from "./promptView";
import BlPrompt from "../components/soft/BlPrompt.vue";
import BlPill from "../components/soft/BlPill.vue";
import BlCoachMark from "../components/soft/BlCoachMark.vue";

const props = defineProps<{
  prompt: PromptView | null;
  controlsVisible: boolean;
  /* coach 每步的几何已由 content 换算到播放器局部坐标。 */
  coach?: PromptCoachStep[];
  /** 卡片中心与底边；宿主就是播放器绘制框。 */
  anchor?: { left: number; top: number; width: number };
  /** 播放器绘制框窄于 640px：胶囊改两行网格并使用短动作名。 */
  narrow?: boolean;
  /** 从播放器左上角起算的气泡中心、底边和按钮中心；width 为实际可用宽度。 */
  entry?: { x: number; bottomY: number; pointer: number; width: number };
}>();
const emit = defineEmits<{ coachDone: [] }>();
const { t } = useTranslation();
const expanded = ref(false);
const step = ref(0);
const error = ref(false);
const saving = ref(false);
const coachFinished = ref(false);

const progress = computed(() => coachProgress(step.value, props.coach?.length ?? 0));
const activeCoach = computed(() => {
  if (coachFinished.value || progress.value.total === 0) return undefined;
  return props.coach?.[progress.value.index];
});
/* 胶囊不需要折叠：它本身就是控制栏隐藏时的形态。 */
const collapsed = computed(() => Boolean(props.prompt) && !props.controlsVisible
  && props.prompt?.variant !== "pill" && !expanded.value);
const displayTitle = computed(() => props.narrow ? props.prompt?.shortTitle ?? props.prompt?.title : props.prompt?.title);
const displayMessage = computed(() => props.narrow ? props.prompt?.shortMessage ?? props.prompt?.message : props.prompt?.message);
const copy = computed(() => {
  const prompt = props.prompt;
  return {
    primary: prompt?.primary?.label,
    secondary: prompt?.secondary?.label,
    tertiary: prompt?.tertiary?.label,
    dismiss: prompt?.dismiss?.label,
  };
});
const coachTitle = computed(() => t("promptGuideTitle"));
const coachCopy = computed(() => activeCoach.value?.message ?? "");
const coachStepLabel = computed(() => `${progress.value.index + 1}/${progress.value.total}`);
const coachNextLabel = computed(() => (progress.value.last ? t("promptDone") : t("promptNext")));
const failureLabel = computed(() => props.prompt?.errorLabel ?? t("commonActionFailed"));
const entryAnchor = computed(() => !collapsed.value && props.prompt?.variant === "first-run" ? props.entry : undefined);
/* 胶囊按内容定宽并以中心对齐；卡片用 content 给的 420px 上限内缩。 */
const anchorStyle = computed(() => {
  const anchor = props.anchor;
  if (!anchor) return {};
  const base = { left: `${anchor.left}px`, "--bl2-prompt-bottom-y": `${anchor.top}px` };
  const pill = collapsed.value || props.prompt?.variant === "pill";
  const entry = entryAnchor.value;
  if (entry) return { left: `${entry.x}px`, "--bl2-entry-bottom-y": `${entry.bottomY}px`, width: `${entry.width}px` };
  return pill ? base : { ...base, width: `${anchor.width}px` };
});
/* 箭头跟着入口按钮走：气泡夹边后仍指向按钮中心，且留在气泡内。 */
const arrowX = computed(() => {
  const entry = entryAnchor.value;
  if (!entry) return undefined;
  const offset = entry.pointer - (entry.x - entry.width / 2);
  const margin = Math.min(20, entry.width / 2);
  return Math.max(margin, Math.min(offset, entry.width - margin)) - 6;
});

watch(
  () => props.prompt?.key,
  () => {
    expanded.value = false;
    error.value = false;
  },
);

watch(
  () => props.coach,
  () => {
    step.value = 0;
    coachFinished.value = false;
  },
);

/* 每个动作都等真实结果：失败留在原处，成功才收起。 */
async function perform(action: PromptAction | undefined): Promise<void> {
  if (!action || saving.value) return;
  saving.value = true;
  error.value = false;
  try {
    await action.run();
    expanded.value = false;
  } catch {
    error.value = true;
  } finally {
    saving.value = false;
  }
}

function dismiss(): void {
  void perform(props.prompt?.dismiss);
}

function primary(): void {
  void perform(props.prompt?.primary);
}

function secondary(): void {
  void perform(props.prompt?.secondary);
}

function tertiary(): void {
  void perform(props.prompt?.tertiary);
}

function next(): void {
  if (progress.value.last) finishCoach();
  else step.value++;
}

function finishCoach(): void {
  coachFinished.value = true;
  emit("coachDone");
}
</script>
<template>
  <div class="bl2-prompt-layer" :data-narrow="narrow ? 'true' : undefined">
    <div
      v-if="prompt"
      class="bl2-prompt-anchor"
      :data-collapsed="collapsed ? 'true' : undefined"
      :data-entry="entryAnchor ? 'true' : undefined"
      :data-batch="prompt.batchId || undefined"
      :style="anchorStyle"
    >
      <BlPill
        v-if="collapsed"
        :text="displayTitle ?? ''"
        :action-label="t('promptExpand')"
        @action="expanded = true"
      />
      <BlPill
        v-else-if="prompt.variant === 'pill'"
        :text="error ? failureLabel : (displayTitle ?? '')"
        :state="error ? 'error' : prompt.tone === 'warning' ? 'warning' : prompt.tone === 'error' ? 'error' : 'default'"
        :action-label="copy.primary"
        :action-label-short="prompt.primary?.shortLabel"
        :secondary-label="copy.secondary"
        :secondary-label-short="prompt.secondary?.shortLabel"
        :tertiary-label="copy.tertiary"
        :tertiary-label-short="prompt.tertiary?.shortLabel"
        :close-label="prompt.tone === 'error' ? t('commonClose') : undefined"
        :busy="saving"
        @action="primary"
        @secondary="secondary"
        @tertiary="tertiary"
        @close="prompt.close"
      />
      <BlPrompt
        v-else
        :title="displayTitle ?? ''"
        :message="displayMessage"
        :variant="prompt.variant === 'first-run' ? 'first-run' : 'card'"
        :chip="prompt.chip"
        :arrow-x="arrowX"
        :state="error ? 'error' : 'default'"
        :busy="saving"
        :close-label="t('commonClose')"
        :primary-label="copy.primary"
        :secondary-label="copy.secondary"
        :dismiss-label="copy.dismiss"
        @primary="primary"
        @secondary="secondary"
        @dismiss="dismiss"
        @close="prompt.close"
      >
        <p
          v-if="error"
          class="bl2-prompt-failure"
          role="status"
        >
          {{ failureLabel }}
        </p>
        <a
          v-if="prompt.link"
          class="bl2-prompt-link"
          :href="prompt.link.href"
          target="_blank"
          rel="noopener noreferrer"
          referrerpolicy="no-referrer"
        >{{ prompt.link.label }}<span aria-hidden="true"> ↗</span></a>
      </BlPrompt>
    </div>
    <BlCoachMark
      v-if="activeCoach"
      :title="coachTitle"
      :target="activeCoach.target"
      :tip="activeCoach.tip"
      :message="coachCopy"
      :step="coachStepLabel"
      :next-label="coachNextLabel"
      :skip-label="t('commonSkip')"
      @next="next"
      @skip="finishCoach"
    />
  </div>
</template>
