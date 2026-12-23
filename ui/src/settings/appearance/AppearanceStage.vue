<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { Role } from "../../../../extension/src/settingsTypes";
import { useTranslation } from "i18next-vue";
import type { SettingsState } from "../../lib/storage";
import { POSITION_RANGE, RANGES, ROLES, centerKey, styleKey, type StageStyleSuffix } from "./constants";
import { containerStyle, lineStyle } from "./lineStyle";
import { centerFromPointer, constrainCenter } from "./position";
import { sizeFromCorner, widthFromEdge } from "./numeric";
import { layoutStage, REFERENCE_FRAME, type CenterBounds } from "./stageLayout";

const props = defineProps<{
  settings: SettingsState;
  role: Role;
  longText: boolean;
  draft: number | null;
}>();
const emit = defineEmits<{
  select: [role: Role];
  "update:draft": [value: number | null];
  commit: [value: number, role: Role];
  step: [direction: -1 | 1, shift: boolean, role: Role];
  "update:style": [suffix: StageStyleSuffix, value: number | null];
  styleCommit: [suffix: StageStyleSuffix, value: number, role: Role];
  /** 自然盒高换算出的最小中心距百分比；组的拖动 / 数字输入 / 方向键都按它夹取。 */
  "min-gap": [value: number];
  /** 按实测盒高与上下安全余量推导出的各行合法 CenterY 范围。 */
  "center-bounds": [value: Record<Role, CenterBounds>];
}>();
const { t } = useTranslation();
const stageEl = ref<HTMLElement | null>(null);
const lineEls = reactive<Partial<Record<Role, HTMLElement>>>({});
const heights = reactive<Record<Role, number>>({ primary: 0, secondary: 0 });
const stageWidth = ref(REFERENCE_FRAME.width);
const previewScale = computed(() => stageWidth.value / REFERENCE_FRAME.width);
const layout = computed(() => layoutStage({
  settings: props.settings,
  heights,
  draft: props.draft === null ? null : { role: props.role, y: props.draft },
}));
const playerStyle = computed(() => ({
  position: "absolute" as const,
  width: `${REFERENCE_FRAME.width}px`,
  height: `${REFERENCE_FRAME.height}px`,
  transform: `scale(${previewScale.value})`,
  transformOrigin: "top left",
}));
const measured = computed(() => heights.primary > 0 && heights.secondary > 0);
/* 盒高一变就重报：行距来自共享播放器几何，组的位置提交与画板拖动用同一个百分比与边缘范围。 */
watch(() => layout.value.minCenterGap, (value) => emit("min-gap", value), { immediate: true });
watch(() => layout.value.centerBounds, (value) => emit("center-bounds", value), { immediate: true });
/* 拖动中在盒子外显示的当前值；画板左上角 HUD 仅在聚焦或拖动期间显现，避免与顶栏读数重复。 */
const dragReadout = ref<{ role: Role; text: string } | null>(null);
const stageFocused = ref(false);
function onStageFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  if (next && typeof Node !== "undefined" && next instanceof Node && stageEl.value?.contains(next)) return;
  stageFocused.value = false;
}

let observer: ResizeObserver | undefined;
function readSizes(): void {
  const stageWidthPx = stageEl.value?.clientWidth ?? 0;
  stageWidth.value = stageWidthPx > 0 ? stageWidthPx : REFERENCE_FRAME.width;
  // offsetHeight 不含外层 transform；只测自然内容盒，容量裁切由共享计算输出。
  for (const role of ROLES) heights[role] = lineEls[role]!.offsetHeight;
}
onMounted(() => {
  readSizes();
  observer = new ResizeObserver(readSizes);
  observer.observe(stageEl.value!);
  for (const role of ROLES) observer.observe(lineEls[role]!);
});
onBeforeUnmount(() => observer?.disconnect());

const ROW_LABELS: Record<Role, [string, string]> = {
  primary: ["appearanceSubtitleFirst", "上行字幕"],
  secondary: ["appearanceSubtitleSecond", "下行字幕"],
};
/* 默认样本用原型长句；压力开关换成同语言角色的更长样本，两行仍各说一种语言 */
const SAMPLE_KEYS: Record<Role, [string, string]> = {
  primary: ["appearanceSampleFirst", "第一字幕"],
  secondary: ["appearanceSampleSecond", "第二字幕"],
};
const LONG_SAMPLE_KEYS: Record<Role, [string, string]> = {
  primary: ["appearanceSampleLongFirst", "第一字幕长句"],
  secondary: ["appearanceSampleLongSecond", "第二字幕长句"],
};
function rowLabel(role: Role): string {
  return t(ROW_LABELS[role][0], { defaultValue: ROW_LABELS[role][1] });
}
/* 无障碍名称与原型一致：「第一字幕: 位置」，值文本只报百分比 */
function lineAriaLabel(role: Role): string {
  return `${rowLabel(role)}: ${t("appearancePosition", { defaultValue: "位置" })}`;
}
function positionReadout(role: Role): string {
  return t("appearanceEditReadoutPosition", { p1: valueNow(role), defaultValue: "位置 {{p1}}% · 画面高度" });
}
function sizeReadout(role: Role): string {
  return t("appearanceEditReadoutSize", { p1: sizeNow(role), defaultValue: "字号 {{p1}}px" });
}
function sample(role: Role): string {
  const [key, fallback] = props.longText ? LONG_SAMPLE_KEYS[role] : SAMPLE_KEYS[role];
  return t(key, { defaultValue: fallback });
}
function valueNow(role: Role): number {
  return role === props.role && props.draft !== null ? props.draft : props.settings[centerKey(role)];
}
function sizeNow(role: Role): number {
  return Number(props.settings[styleKey(role, "FontSize")]);
}
function widthNow(role: Role): number {
  return Number(props.settings[styleKey(role, "MaxWidth")]);
}
function select(role: Role): void {
  emit("select", role);
}

/* 选中环与细轮廓按屏幕像素折算，缩放画板时不随参考帧变粗；两者都是描边，不改变文字排版 */
function lineBoxStyle(role: Role): Record<string, string | number> {
  const scale = previewScale.value;
  const ring = 1.5 / scale;
  const halo = 3 / scale;
  return {
    ...lineStyle(props.settings, role),
    "--bl2-outline-w": `${1 / scale}px`,
    "--bl2-outline-gap": `${2 / scale}px`,
    ...(role === props.role
      ? { boxShadow: `0 0 0 ${ring}px var(--bl2-ref-coral-on-dark), 0 0 0 ${halo}px rgb(9 13 20 / 78%)` }
      : {}),
  };
}
/* 容器就是最大宽度边界（width:100% 被 maxWidth 夹住）；宽度带与间距按屏幕像素折算 */
function lineContainerStyle(role: Role): Record<string, string | number> {
  return {
    ...containerStyle(props.settings, role, layout.value.rects[role]),
    "--bl2-band-w": `${2 / previewScale.value}px`,
    "--bl2-band-outset": `${10 / previewScale.value}px`,
    "--bl2-band-dash": `${6 / previewScale.value}px`,
    "--bl2-grip-gap": `${2 / previewScale.value}px`,
    visibility: measured.value ? "visible" : "hidden",
  };
}
const gripStyle = computed(() => {
  const scale = previewScale.value;
  return {
    width: `${22 / scale}px`,
    height: `${22 / scale}px`,
    borderWidth: `${2 / scale}px`,
  };
});
const edgeGripStyle = computed(() => {
  const scale = previewScale.value;
  return {
    width: `${12 / scale}px`,
    height: `${34 / scale}px`,
    borderWidth: `${2 / scale}px`,
  };
});
const dragReadoutStyle = computed(() => {
  const readout = dragReadout.value;
  if (!readout) return {};
  const scale = previewScale.value;
  const rect = layout.value.rects[readout.role];
  const above = rect.top * scale > 26;
  return {
    top: above ? `${rect.top * scale - 6}px` : `${(rect.top + rect.height) * scale + 6}px`,
    left: "50%",
    transform: above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
  };
});

/* ---- 行体拖动：保留抓取偏移；先选行，松手只提交该行，额外指针不接管当前手势 ---- */
let drag: { role: Role; pointerId: number; grabOffsetPx: number; last: number | null } | null = null;
function onPointerDown(event: PointerEvent, role: Role): void {
  if (drag || gripDrag || (event.pointerType === "mouse" && event.button !== 0)) return;
  select(role);
  const stageRect = stageEl.value!.getBoundingClientRect();
  if (stageRect.width <= 0 || stageRect.height <= 0) return;
  const rect = layout.value.rects[role];
  drag = {
    role,
    pointerId: event.pointerId,
    grabOffsetPx: event.clientY - (stageEl.value!.getBoundingClientRect().top
      + (rect.top + rect.height / 2) * previewScale.value),
    last: null,
  };
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  target.focus({ preventScroll: true });
  event.preventDefault();
}
function onPointerMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const box = stageEl.value!.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return;
  const y = centerFromPointer({
    clientY: event.clientY, stageTop: box.top, stageHeight: box.height, grabOffsetPx: drag.grabOffsetPx,
  });
  if (y === null) return;
  // 拖动与键盘共用同一约束：先按实测盒高安全边缘夹取，再停在另一行外侧 minCenterGap 处
  const bounds = layout.value.centerBounds[drag.role];
  const boundedY = Math.min(bounds.max, Math.max(bounds.min, y));
  const value = constrainCenter(boundedY, drag.role, props.settings, layout.value.minCenterGap);
  drag.last = value;
  dragReadout.value = {
    role: drag.role,
    text: t("appearanceEditReadoutPosition", { p1: value, defaultValue: "位置 {{p1}}% · 画面高度" }),
  };
  emit("update:draft", value);
}
function onPointerUp(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const { last, role } = drag;
  drag = null;
  dragReadout.value = null;
  (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  if (last !== null) emit("commit", last, role);
  else emit("update:draft", null);
}
function onPointerCancel(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  drag = null;
  dragReadout.value = null;
  emit("update:draft", null);
}
function onKeydown(event: KeyboardEvent, role: Role): void {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  select(role);
  emit("step", event.key === "ArrowUp" ? -1 : 1, event.shiftKey, role);
}

/* ---- 角 / 边手柄：角按指针到盒中心的距离比缩字号，边按参考帧位移改最大宽度 ----
   拖动期间只写草稿，松手单次提交，取消回退草稿；中心在拖动中不动（盒子以 CenterY 锚定）。 */
type GripKind = "size" | "width-left" | "width-right";
let gripDrag: {
  role: Role;
  kind: GripKind;
  pointerId: number;
  centerX: number;
  centerY: number;
  startDistancePx: number;
  startClientX: number;
  startSize: number;
  startWidth: number;
  last: number | null;
} | null = null;
const GRIP_SUFFIX: Record<GripKind, StageStyleSuffix> = {
  size: "FontSize",
  "width-left": "MaxWidth",
  "width-right": "MaxWidth",
};
function onGripPointerDown(event: PointerEvent, role: Role, kind: GripKind): void {
  if (gripDrag || drag || (event.pointerType === "mouse" && event.button !== 0)) return;
  event.preventDefault();
  event.stopPropagation();
  select(role);
  const stageBox = stageEl.value!.getBoundingClientRect();
  if (stageBox.width <= 0 || stageBox.height <= 0) return;
  const scale = previewScale.value;
  const rect = layout.value.rects[role];
  const centerX = stageBox.left + stageBox.width / 2;
  const centerY = stageBox.top + (rect.top + rect.height / 2) * scale;
  gripDrag = {
    role,
    kind,
    pointerId: event.pointerId,
    centerX,
    centerY,
    startDistancePx: Math.hypot(event.clientX - centerX, event.clientY - centerY),
    startClientX: event.clientX,
    startSize: sizeNow(role),
    startWidth: widthNow(role),
    last: null,
  };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}
function onGripPointerMove(event: PointerEvent): void {
  if (!gripDrag || event.pointerId !== gripDrag.pointerId) return;
  const suffix = GRIP_SUFFIX[gripDrag.kind];
  const value = gripDrag.kind === "size"
    ? sizeFromCorner({
      startSize: gripDrag.startSize,
      startDistancePx: gripDrag.startDistancePx,
      distancePx: Math.hypot(event.clientX - gripDrag.centerX, event.clientY - gripDrag.centerY),
      range: RANGES.FontSize,
    })
    : widthFromEdge({
      startWidth: gripDrag.startWidth,
      deltaX: (event.clientX - gripDrag.startClientX) / previewScale.value,
      edge: gripDrag.kind === "width-right" ? "right" : "left",
      frameWidth: REFERENCE_FRAME.width,
      range: RANGES.MaxWidth,
    });
  gripDrag.last = value;
  dragReadout.value = {
    role: gripDrag.role,
    text: suffix === "FontSize"
      ? t("appearanceEditReadoutSize", { p1: value, defaultValue: "字号 {{p1}}px" })
      : t("appearanceEditReadoutWidth", { p1: value, defaultValue: "最大宽度 {{p1}}% · 画面宽度" }),
  };
  emit("update:style", suffix, value);
}
function onGripPointerUp(event: PointerEvent): void {
  if (!gripDrag || event.pointerId !== gripDrag.pointerId) return;
  const { role, kind, last } = gripDrag;
  const suffix = GRIP_SUFFIX[kind];
  gripDrag = null;
  dragReadout.value = null;
  (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  if (last !== null) emit("styleCommit", suffix, last, role);
  else emit("update:style", suffix, null);
}
function onGripPointerCancel(event: PointerEvent): void {
  if (!gripDrag || event.pointerId !== gripDrag.pointerId) return;
  const suffix = GRIP_SUFFIX[gripDrag.kind];
  gripDrag = null;
  dragReadout.value = null;
  emit("update:style", suffix, null);
}
</script>

<template>
  <div
    ref="stageEl"
    role="group"
    :aria-label="t('appearanceStageAria', { defaultValue: '外观示意画板' })"
    class="stage-frame relative w-full aspect-video overflow-hidden"
    :style="{
      aspectRatio: '16 / 9',
    }"
    @focusin="stageFocused = true"
    @focusout="onStageFocusOut"
  >
    <div class="stage-scenery" aria-hidden="true" />
    <div v-if="measured && (stageFocused || dragReadout !== null)" class="stage-readout" aria-hidden="true">
      <span class="stage-readout-name">{{ rowLabel(role) }}</span>
      <span class="stage-readout-value">{{ positionReadout(role) }} · {{ sizeReadout(role) }}</span>
    </div>
    <div v-if="dragReadout" class="stage-drag-readout" :style="dragReadoutStyle" aria-hidden="true">
      {{ dragReadout.text }}
    </div>
    <div :style="playerStyle">
      <div
        v-for="lineRole in ROLES"
        :key="lineRole"
        :data-role="lineRole"
        role="slider"
        :tabindex="0"
        aria-orientation="vertical"
        :aria-label="lineAriaLabel(lineRole)"
        :aria-valuemin="POSITION_RANGE.min"
        :aria-valuemax="POSITION_RANGE.max"
        :aria-valuenow="valueNow(lineRole)"
        :aria-valuetext="positionReadout(lineRole)"
        :title="t('appearanceStageHint')"
        :data-band="lineRole === role ? 'true' : undefined"
        class="line-hit touch-none select-none"
        :style="lineContainerStyle(lineRole)"
        @focus="select(lineRole)"
        @click="select(lineRole)"
        @pointerdown="onPointerDown($event, lineRole)"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerCancel"
        @lostpointercapture="onPointerCancel"
        @keydown="onKeydown($event, lineRole)"
      >
        <div
          :ref="(el) => { if (el) lineEls[lineRole] = el as HTMLElement; }"
          class="line-box"
          :data-selected="lineRole === role ? 'true' : undefined"
          :style="lineBoxStyle(lineRole)"
        >
          <span>{{ sample(lineRole) }}</span>
          <template v-if="lineRole === role">
            <div
              data-bl2-part="size-grip"
              data-grip="corner-br"
              aria-hidden="true"
              class="stage-grip stage-grip-corner grip-br"
              :style="gripStyle"
              @pointerdown="onGripPointerDown($event, lineRole, 'size')"
              @pointermove="onGripPointerMove"
              @pointerup="onGripPointerUp"
              @pointercancel="onGripPointerCancel"
              @lostpointercapture="onGripPointerCancel"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13 3 9.5 6.5M3 13l3.5-3.5" />
              </svg>
            </div>
            <div
              data-bl2-part="size-grip"
              data-grip="corner-tr"
              aria-hidden="true"
              class="stage-grip stage-grip-corner grip-tr"
              :style="gripStyle"
              @pointerdown="onGripPointerDown($event, lineRole, 'size')"
              @pointermove="onGripPointerMove"
              @pointerup="onGripPointerUp"
              @pointercancel="onGripPointerCancel"
              @lostpointercapture="onGripPointerCancel"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13 3 9.5 6.5M3 13l3.5-3.5" />
              </svg>
            </div>
          </template>
        </div>
        <template v-if="lineRole === role">
          <div
            data-bl2-part="width-grip"
            data-grip="edge-left"
            aria-hidden="true"
            class="stage-grip stage-grip-edge grip-left"
            :style="edgeGripStyle"
            @pointerdown="onGripPointerDown($event, lineRole, 'width-left')"
            @pointermove="onGripPointerMove"
            @pointerup="onGripPointerUp"
            @pointercancel="onGripPointerCancel"
            @lostpointercapture="onGripPointerCancel"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M7 3 4 8l3 5M9 3l3 5-3 5" />
            </svg>
          </div>
          <div
            data-bl2-part="width-grip"
            data-grip="edge-right"
            aria-hidden="true"
            class="stage-grip stage-grip-edge grip-right"
            :style="edgeGripStyle"
            @pointerdown="onGripPointerDown($event, lineRole, 'width-right')"
            @pointermove="onGripPointerMove"
            @pointerup="onGripPointerUp"
            @pointercancel="onGripPointerCancel"
            @lostpointercapture="onGripPointerCancel"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M7 3 4 8l3 5M9 3l3 5-3 5" />
            </svg>
          </div>
          <div data-bl2-part="band-edge" class="band-edge band-top" aria-hidden="true" />
          <div data-bl2-part="band-edge" class="band-edge band-bottom" aria-hidden="true" />
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Frosted Slate 16:9 参考舞台：冷岩蓝夜底与 10px 圆角 */
.stage-frame {
  border: 1px solid var(--bl2-rule-2);
  border-radius: 10px;
  background: linear-gradient(180deg, #151e2c, #090d14);
  user-select: none;
}

.stage-scenery {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(60% 55% at 62% 36%, rgb(243 129 96 / 10%), transparent 68%),
    radial-gradient(50% 60% at 28% 44%, rgb(82 130 198 / 16%), transparent 72%),
    linear-gradient(180deg, #151e2c 0%, #090d14 100%);
}

/* 行体是位置拖动面；手柄各自覆盖光标语义。选中行抬到另一行之上，
   让伸出文字盒的角手柄不被相邻行的整条命中带覆盖 */
.line-hit {
  cursor: move;
  z-index: 0;
}

.line-hit[data-band="true"] {
  z-index: 1;
  border-radius: calc(var(--bl2-outline-gap, 2px) * 4);
  background-color: rgb(15 21 31 / 65%);
}

/* 未选中行：冷岩虚线轮廓（宽度与偏移由屏幕像素折算，画板缩放不变粗），悬停加深；选中改用珊瑚环 */
.line-box {
  position: relative;
  outline: var(--bl2-outline-w, 1px) dashed rgb(186 212 240 / 24%);
  outline-offset: var(--bl2-outline-gap, 2px);
}

.line-hit:hover .line-box {
  outline-color: rgb(186 212 240 / 56%);
}

.line-box[data-selected="true"] {
  outline: none;
}

/* 选中行的最大宽度带：边界竖线比文字盒上下各出 10 屏幕像素，短文本也能看见真实宽度上限 */
.line-hit[data-band="true"]::before,
.line-hit[data-band="true"]::after {
  content: "";
  position: absolute;
  top: calc(-1 * var(--bl2-band-outset, 10px));
  bottom: calc(-1 * var(--bl2-band-outset, 10px));
  width: var(--bl2-band-w, 2px);
  background: var(--bl2-ref-coral-on-dark);
  opacity: 0.72;
  pointer-events: none;
}

/* 上下各一条很淡的横向虚线，把两条竖线连成完整宽度区域；不进入文字盒、不压选中环 */
.band-edge {
  position: absolute;
  left: 0;
  right: 0;
  height: var(--bl2-band-w, 2px);
  background-image: repeating-linear-gradient(
    to right,
    var(--bl2-ref-coral-on-dark) 0 var(--bl2-band-dash, 6px),
    transparent var(--bl2-band-dash, 6px) calc(var(--bl2-band-dash, 6px) * 2)
  );
  opacity: 0.3;
  pointer-events: none;
}

.band-top {
  top: calc(-1 * var(--bl2-band-outset, 10px));
}

.band-bottom {
  bottom: calc(-1 * var(--bl2-band-outset, 10px));
}

.line-hit[data-band="true"]::before {
  left: 0;
}

.line-hit[data-band="true"]::after {
  right: 0;
}

/* 聚焦与选中分开：选中是深岩珊瑚环，聚焦是设计令牌的焦点环 */
.line-hit:focus-visible {
  outline: 2px solid var(--bl2-focus);
  outline-offset: 3px;
}

/* 画板读数：当前行位置百分比与字号，屏幕像素尺寸，不随参考帧缩放 */
.stage-readout {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid rgb(186 212 240 / 18%);
  border-radius: var(--bl2-ref-radius-full);
  color: var(--bl2-ref-cream);
  background: rgb(15 21 31 / 86%);
  font: 500 11px / 1.35 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}

.stage-readout-name {
  font-weight: 700;
}

.stage-readout-value {
  color: var(--bl2-ref-cream-muted);
}

/* 拖动读数：在盒子外上方（贴顶时翻到下方），不遮挡文字，也不接管指针 */
.stage-drag-readout {
  position: absolute;
  z-index: 4;
  padding: 3px 9px;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: var(--bl2-ref-radius-full);
  color: #0e1724;
  background: var(--bl2-ref-coral-on-dark);
  box-shadow: 0 4px 12px rgb(0 0 0 / 45%);
  font: 500 11.5px / 1.3 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  white-space: nowrap;
}

/* 手柄：选中行四个，位置随内容盒角 / 边 */
.stage-grip {
  position: absolute;
  z-index: 3;
  display: grid;
  place-items: center;
  border-style: solid;
  border-color: rgb(9 13 20 / 84%);
  border-radius: var(--bl2-ref-radius-full);
  color: #0e1724;
  background: var(--bl2-ref-coral-on-dark);
  box-shadow: 0 0 0 calc(var(--bl2-outline-w, 1px) * 1.5) rgb(9 13 20 / 82%);
  touch-action: none;
}

.stage-grip svg {
  width: 68%;
  height: 68%;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.stage-grip-corner {
  cursor: nwse-resize;
}

.grip-tr {
  cursor: nesw-resize;
}

.grip-br {
  cursor: nwse-resize;
}

.stage-grip-edge {
  cursor: ew-resize;
}

/* 角手柄位于文字盒右角外侧并与上下边对齐中线，短单行不压字、贴底不裁切 */
.grip-br {
  right: 0;
  bottom: 0;
  transform: translate(calc(100% + var(--bl2-grip-gap, 2px)), 50%);
}

.grip-tr {
  right: 0;
  top: 0;
  transform: translate(calc(100% + var(--bl2-grip-gap, 2px)), -50%);
}

/* 宽度手柄在最大宽度边界内侧，和角手柄水平分开 */
.grip-left {
  left: var(--bl2-grip-gap, 2px);
  top: 50%;
  transform: translateY(-50%);
}

.grip-right {
  right: var(--bl2-grip-gap, 2px);
  top: 50%;
  transform: translateY(-50%);
}
</style>
