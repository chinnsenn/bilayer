<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  type DialogContentEmits,
} from "reka-ui";
import { X } from "@lucide/vue";
import { useSoftTheme } from "./theme";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{
  open?: boolean;
  defaultOpen?: boolean;
  title: string;
  description: string;
  closeLabel: string;
  disabled?: boolean;
  modal?: boolean;
  overlayClass?: string;
  focusableBody?: boolean;
  /** 原型没有关闭图标时只留调用方页脚动作；Escape 与归焦仍由原语负责 */
  hideClose?: boolean;
}>(), { open: undefined, modal: true });
const emit = defineEmits<{
  "update:open": [value: boolean];
  escapeKeyDown: DialogContentEmits["escapeKeyDown"];
  pointerDownOutside: DialogContentEmits["pointerDownOutside"];
  openAutoFocus: DialogContentEmits["openAutoFocus"];
  closeAutoFocus: DialogContentEmits["closeAutoFocus"];
}>();
const { portalTarget } = useSoftTheme();
const localOpen = ref(props.defaultOpen === true);
const resolvedOpen = computed(() => props.open ?? localOpen.value);
const bodyEl = ref<HTMLElement>();
const canScrollUp = ref(false);
const canScrollDown = ref(false);
let resizeObserver: ResizeObserver | undefined;
let mutationObserver: MutationObserver | undefined;

function syncScrollCues(): void {
  const el = bodyEl.value;
  if (!el) {
    canScrollUp.value = false;
    canScrollDown.value = false;
    return;
  }
  const { scrollTop, clientHeight, scrollHeight } = el;
  const overflow = scrollHeight - clientHeight > 2;
  canScrollUp.value = overflow && scrollTop > 2;
  canScrollDown.value = overflow && scrollTop + clientHeight < scrollHeight - 2;
}

function stopObservers(): void {
  resizeObserver?.disconnect();
  resizeObserver = undefined;
  mutationObserver?.disconnect();
  mutationObserver = undefined;
}

watch(bodyEl, (el) => {
  stopObservers();
  if (!el) {
    canScrollUp.value = false;
    canScrollDown.value = false;
    return;
  }
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(syncScrollCues);
    resizeObserver.observe(el);
  }
  if (typeof MutationObserver !== "undefined") {
    mutationObserver = new MutationObserver(() => {
      void nextTick(syncScrollCues);
    });
    mutationObserver.observe(el, { childList: true, subtree: true, attributes: true });
  }
  void nextTick(syncScrollCues);
});

watch(resolvedOpen, (open) => {
  if (open) void nextTick(syncScrollCues);
});

onBeforeUnmount(stopObservers);

function openChanged(value: boolean) {
  // disabled 只锁打开动作；受控方显式传 open 仍然生效，不吞掉调用者意图。
  if (props.disabled && value) return;
  localOpen.value = value;
  emit("update:open", value);
}
</script>
<template>
  <DialogRoot :open="resolvedOpen" :modal="modal" @update:open="openChanged">
    <DialogTrigger v-if="$slots.trigger" as-child :disabled="disabled || undefined" :aria-disabled="disabled || undefined">
      <slot name="trigger" :disabled="disabled" />
    </DialogTrigger>
    <DialogPortal v-if="portalTarget" :to="portalTarget">
      <DialogOverlay data-bl2-part="dialog-overlay" :class="overlayClass" />
      <DialogContent
        v-bind="$attrs"
        data-bl2-part="dialog"
        :data-has-footer="$slots.footer ? 'true' : undefined"
        @escape-key-down="emit('escapeKeyDown', $event)"
        @pointer-down-outside="emit('pointerDownOutside', $event)"
        @open-auto-focus="emit('openAutoFocus', $event)"
        @close-auto-focus="emit('closeAutoFocus', $event)"
      >
        <header class="bl2-dialog-header">
          <slot name="heading-prefix" />
          <div class="bl2-dialog-heading">
            <DialogTitle class="bl2-dialog-title">{{ title }}</DialogTitle>
            <DialogDescription v-if="description" class="bl2-dialog-description">{{ description }}</DialogDescription>
          </div>
          <slot name="header-actions" />
          <DialogClose v-if="!hideClose && $slots.close" as-child><slot name="close" /></DialogClose>
          <DialogClose v-else-if="!hideClose" data-bl2-part="dialog-close" :aria-label="closeLabel"><X :size="18" :stroke-width="1.75" aria-hidden="true" /></DialogClose>
        </header>
        <div
          ref="bodyEl"
          class="bl2-dialog-body"
          :tabindex="focusableBody ? 0 : undefined"
          :data-can-scroll-up="canScrollUp ? 'true' : undefined"
          :data-can-scroll-down="canScrollDown ? 'true' : undefined"
          @scroll.passive="syncScrollCues"
        ><slot /></div>
        <footer v-if="$slots.footer" class="bl2-dialog-footer"><slot name="footer" /></footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
