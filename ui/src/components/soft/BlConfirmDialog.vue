<script setup lang="ts">
import { nextTick, ref, useId, type ComponentPublicInstance } from "vue";
import {
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from "reka-ui";
import BlButton from "./BlButton.vue";
import { useSoftTheme } from "./theme";

const props = defineProps<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant?: "danger" | "primary";
  cancelLabel: string;
  /** 忙碌时替换确认文案；缺省沿用确认文案加省略号 */
  busyLabel?: string;
  busy?: boolean;
  error?: string;
  trigger: HTMLElement | undefined;
  fallbackFocus?: HTMLElement;
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [];
}>();
const { portalTarget } = useSoftTheme();
const cancelButton = ref<ComponentPublicInstance>();
const confirmButton = ref<ComponentPublicInstance>();
const errorId = `bl2-confirm-error-${useId()}`;

function openChanged(value: boolean): void {
  if (props.busy) return;
  emit("update:open", value);
}
function focusCancel(event: Event): void {
  event.preventDefault();
  void nextTick(() => cancelButton.value?.$el.focus({ preventScroll: true }));
}
function restoreFocus(event: Event): void {
  event.preventDefault();
  if (props.open) {
    void nextTick(() => confirmButton.value?.$el.focus({ preventScroll: true }));
    return;
  }
  const target = props.trigger?.isConnected ? props.trigger : props.fallbackFocus;
  target?.focus({ preventScroll: true });
}
function cancel(event?: Event): void {
  event?.preventDefault();
  openChanged(false);
}
function confirm(): void {
  if (props.busy) return;
  emit("confirm");
}
</script>

<template>
  <AlertDialogRoot :open="open" @update:open="openChanged">
    <AlertDialogPortal v-if="portalTarget" :to="portalTarget">
      <AlertDialogOverlay data-bl2-part="dialog-overlay" />
      <AlertDialogContent
        data-bl2-part="dialog"
        data-variant="confirm"
        :aria-busy="busy || undefined"
        @open-auto-focus="focusCancel"
        @close-auto-focus="restoreFocus"
        @escape-key-down="cancel"
        @pointer-down-outside.prevent
        @interact-outside.prevent
      >
        <header class="bl2-dialog-heading">
          <AlertDialogTitle class="bl2-dialog-title">{{ title }}</AlertDialogTitle>
          <AlertDialogDescription class="bl2-dialog-description">{{ description }}</AlertDialogDescription>
        </header>
        <slot />
        <p v-if="error" :id="errorId" class="bl2-confirm-error" role="alert">{{ error }}</p>
        <footer class="bl2-dialog-footer">
          <BlButton ref="cancelButton" :disabled="busy" @click="cancel">{{ cancelLabel }}</BlButton>
          <BlButton
            ref="confirmButton"
            :variant="confirmVariant ?? 'danger'"
            :busy="busy"
            :aria-describedby="error ? errorId : undefined"
            @click="confirm"
          >
            {{ busy && busyLabel ? busyLabel : confirmLabel }}<span v-if="busy && !busyLabel" aria-hidden="true">…</span>
          </BlButton>
        </footer>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
