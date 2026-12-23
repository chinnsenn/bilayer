<!--
[INPUT]: 字幕动作、冻结句入口与播放器边界。
[OUTPUT]: 导出键盘循环、复制反馈与术语表新增菜单。
[POS]: player-menu/ 的字幕右键菜单，入口能力由 content 注入。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { ContextMenuEntry, ContextMenuEntryId, ContextMenuRequestOutcome } from "./contextMenuModel";

const EDGE_MARGIN = 8;

const props = defineProps<{
  entries: ContextMenuEntry[];
  position: { x: number; y: number };
  pointer?: { x: number; y: number };
  bounds?: { width: number; height: number };
  copy: (text: string) => Promise<boolean>;
  viewRequest: () => Promise<ContextMenuRequestOutcome>;
  adjustAppearance: () => void;
  addGlossary?: () => Promise<boolean>;
  close: () => void;
}>();
const { t } = useTranslation();
const status = ref<"idle" | "copied" | "failed" | "unavailable" | "stale" | "requestFailed" | "glossaryFailed">("idle");
const glossaryBusy = ref(false);
const activeIndex = ref(-1);
const items = ref<HTMLButtonElement[]>([]);
const menuEl = ref<HTMLElement | null>(null);
const clampedPosition = ref<{ x: number; y: number } | null>(null);
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let operation = 0;

const enabledIndices = computed(() => [
  ...props.entries.map((entry, index) => (entry.disabled ? -1 : index)).filter((index) => index >= 0),
  ...(props.addGlossary ? [props.entries.length] : []),
  props.entries.length + (props.addGlossary ? 1 : 0),
]);
const statusText = computed(() => {
  if (status.value === "copied") return t("playbackContextCopied");
  if (status.value === "unavailable") return t("playbackContextRequestUnavailable");
  if (status.value === "stale") return t("playbackContextRequestStale");
  if (status.value === "requestFailed") return t("playbackContextRequestFailed");
  if (status.value === "glossaryFailed") return t("glossaryOpenFailed");
  return t("playbackContextCopyFailed");
});
const labelKeys: Record<ContextMenuEntryId, string> = {
  primary: "playbackContextCopyFirst",
  secondary: "playbackContextCopySecond",
  both: "playbackContextCopyBoth",
  request: "playbackContextViewRequest",
};
const cardStyle = computed(() => {
  const pos = clampedPosition.value ?? props.position;
  return {
    left: `${pos.x}px`,
    top: `${pos.y}px`,
  };
});

/** 挂载与状态行显隐后按实测尺寸夹取边界，底部溢出时优先向上翻转到指针上方。 */
function measureAndClamp(): void {
  const el = menuEl.value;
  const bounds = props.bounds;
  if (!el || !bounds || !(bounds.width > 0) || !(bounds.height > 0)) return;
  const rect = el.getBoundingClientRect?.();
  const width = Number(el.offsetWidth) || Number(rect?.width) || 0;
  const height = Number(el.offsetHeight) || Number(rect?.height) || 0;
  if (!(width > 0) || !(height > 0)) return;
  const anchorX = props.pointer?.x ?? props.position.x;
  const anchorY = props.pointer?.y ?? props.position.y;
  const maxX = Math.max(EDGE_MARGIN, bounds.width - width - EDGE_MARGIN);
  const maxY = Math.max(EDGE_MARGIN, bounds.height - height - EDGE_MARGIN);
  const x = Math.min(Math.max(anchorX, EDGE_MARGIN), maxX);
  const overflowsBottom = anchorY + height + EDGE_MARGIN > bounds.height;
  const preferredY = overflowsBottom && anchorY - height >= EDGE_MARGIN ? anchorY - height : anchorY;
  const y = Math.min(Math.max(preferredY, EDGE_MARGIN), maxY);
  clampedPosition.value = { x, y };
}

function setItemRef(element: unknown, index: number): void {
  if (element) items.value[index] = element as HTMLButtonElement;
}

function focusIndex(index: number): void {
  activeIndex.value = index;
  items.value[index]?.focus?.();
}

function clearStatus(): void {
  operation++;
  if (statusTimer !== null) {
    clearTimeout(statusTimer);
    statusTimer = null;
  }
  status.value = "idle";
}

function adjustAppearance(): void {
  clearStatus();
  props.adjustAppearance();
}

async function addGlossary(): Promise<void> {
  if (!props.addGlossary || glossaryBusy.value) return;
  clearStatus();
  glossaryBusy.value = true;
  try { if (!await props.addGlossary()) status.value = "glossaryFailed"; }
  catch { status.value = "glossaryFailed"; }
  finally { glossaryBusy.value = false; }
}

async function run(entry: ContextMenuEntry): Promise<void> {
  if (entry.disabled) return;
  clearStatus();
  const current = operation;
  if (entry.id === "request") {
    let outcome: ContextMenuRequestOutcome = "failed";
    try {
      outcome = await props.viewRequest();
    } catch {
      outcome = "failed";
    }
    if (current !== operation || outcome === "opened") return;
    status.value = outcome === "failed" ? "requestFailed" : outcome;
  } else {
    let copied = false;
    try {
      copied = await props.copy(entry.text);
    } catch {
      copied = false;
    }
    if (current !== operation) return;
    status.value = copied ? "copied" : "failed";
  }
  const shouldCloseAfterStatus = status.value === "copied";
  statusTimer = setTimeout(() => {
    statusTimer = null;
    if (shouldCloseAfterStatus) props.close();
    else status.value = "idle";
  }, shouldCloseAfterStatus ? 800 : 1200);
}

function move(delta: number): void {
  if (!enabledIndices.value.length) return;
  const current = Math.max(0, enabledIndices.value.indexOf(activeIndex.value));
  const next = (current + delta + enabledIndices.value.length) % enabledIndices.value.length;
  focusIndex(enabledIndices.value[next] ?? -1);
}

function onKeydown(event: KeyboardEvent): void {
  event.stopPropagation();
  if (event.key === "Tab") {
    event.preventDefault();
    move(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    props.close();
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    focusIndex(enabledIndices.value[0] ?? -1);
  } else if (event.key === "End") {
    event.preventDefault();
    focusIndex(enabledIndices.value[enabledIndices.value.length - 1] ?? -1);
  }
}

onMounted(() => {
  void nextTick(() => {
    measureAndClamp();
    if (enabledIndices.value.length) focusIndex(enabledIndices.value[0] ?? -1);
  });
});

watch(status, () => {
  void nextTick(measureAndClamp);
});

onBeforeUnmount(clearStatus);
</script>
<template>
  <div
    ref="menuEl"
    class="bl2-context-menu"
    role="menu"
    :aria-label="t('playbackContextMenuLabel')"
    :style="cardStyle"
    @pointerdown.stop
    @pointerup.stop
    @mousedown.stop
    @mouseup.stop
    @click.stop
    @dblclick.stop
    @contextmenu.stop.prevent
    @keydown="onKeydown"
    @keyup.stop
    @keypress.stop
  >
    <template
      v-for="(entry, index) in entries"
      :key="entry.id"
    >
      <div
        v-if="entry.id === 'request'"
        class="bl2-ctx-sep"
        role="separator"
      />
      <button
        :ref="(element) => setItemRef(element, index)"
        type="button"
        role="menuitem"
        class="bl2-context-menu-item"
        :disabled="entry.disabled"
        @click="run(entry)"
      >
        {{ t(labelKeys[entry.id]) }}
      </button>
    </template>
    <button
      v-if="props.addGlossary"
      :ref="(element) => setItemRef(element, entries.length)"
      type="button"
      role="menuitem"
      class="bl2-context-menu-item"
      :aria-busy="glossaryBusy"
      :aria-disabled="glossaryBusy"
      @click="addGlossary"
    >
      {{ t('playbackContextAddGlossary') }}
    </button>
    <button
      :ref="(element) => setItemRef(element, entries.length + (props.addGlossary ? 1 : 0))"
      type="button"
      role="menuitem"
      class="bl2-context-menu-item"
      @click="adjustAppearance"
    >
      {{ t("playbackContextAdjustAppearance") }}
    </button>

    <p
      v-if="status !== 'idle'"
      class="bl2-context-menu-status"
      :data-state="status"
      role="status"
    >
      {{ statusText }}
    </p>
  </div>
</template>
