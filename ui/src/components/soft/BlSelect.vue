<script setup lang="ts">
import { SelectRoot, SelectTrigger, SelectValue, SelectIcon, SelectPortal, SelectContent, SelectViewport, SelectGroup, SelectLabel, SelectItem, SelectItemText, SelectItemIndicator, SelectScrollUpButton, SelectScrollDownButton, useForwardProps, type SelectRootProps, type SelectContentEmits } from "reka-ui";
import { Check, ChevronDown, ChevronUp } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useSoftTheme } from "./theme";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<Omit<SelectRootProps<string>, "multiple" | "modelValue" | "defaultValue"> & { modelValue?: string; placeholder?: string; welcome?: boolean; options: readonly { value: string; label: string; disabled?: boolean }[] }>(), {
  open: undefined,
});

const emit = defineEmits<{
  "update:modelValue": [value: string]; "update:open": [value: boolean];
  escapeKeyDown: SelectContentEmits["escapeKeyDown"];
  pointerDownOutside: SelectContentEmits["pointerDownOutside"];
  closeAutoFocus: SelectContentEmits["closeAutoFocus"];
}>();
const { portalTarget, surface } = useSoftTheme();
const forwarded = useForwardProps(props);
const localOpen = ref(forwarded.value.defaultOpen ?? false);
const resolvedOpen = computed(() => forwarded.value.open ?? localOpen.value);
const background = new Set<HTMLElement>();
let observer: MutationObserver | undefined;
function restoreBackground() {
  observer?.disconnect(); observer = undefined;
  for (const element of background) element.inert = false;
  background.clear();
}
function openChanged(open: boolean) { localOpen.value = open; emit("update:open", open); }
watch([resolvedOpen, portalTarget], async ([open], _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; restoreBackground(); });
  restoreBackground();
  if (!open) return;
  await nextTick();
  if (!current || !resolvedOpen.value) return;
  const body = portalTarget.value?.ownerDocument.body;
  if (!body) return;
  const synchronize = () => {
    for (const element of background) if (element.getAttribute("data-aria-hidden") !== "true") { element.inert = false; background.delete(element); }
    for (const element of body.querySelectorAll<HTMLElement>('[data-aria-hidden="true"]')) if (!element.inert) { background.add(element); element.inert = true; }
  };
  observer = new MutationObserver(synchronize);
  observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-hidden"] });
  synchronize();
}, { immediate: true });
onBeforeUnmount(restoreBackground);
function update(value: unknown) { if (!props.disabled && typeof value === "string") emit("update:modelValue", value); }
// Reka 的 getActiveElement 只能读取 open 根；使用事件所在的真实 closed 根导航。
function navigateClosed(event: KeyboardEvent) {
  if (event.key === "Escape" && resolvedOpen.value) {
    emit("escapeKeyDown", event);
    if (!event.defaultPrevented) openChanged(false);
    event.preventDefault(); event.stopImmediatePropagation(); return;
  }
  const root = portalTarget.value?.getRootNode();
  if (!(root instanceof ShadowRoot) || root.mode !== "closed" || event.altKey || event.ctrlKey || event.metaKey) return;
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || !(event.currentTarget instanceof HTMLElement)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])'));
  const current = items.findIndex((item) => item === root.activeElement);
  const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowUp" ? Math.max(0, current - 1) : Math.min(items.length - 1, current + 1);
  event.preventDefault(); event.stopImmediatePropagation();
  items[index]?.focus({ preventScroll: true });
}
function focusClosedEntry(event: FocusEvent) {
  const root = portalTarget.value?.getRootNode();
  const content = event.currentTarget;
  if (!(root instanceof ShadowRoot) || root.mode !== "closed" || !(content instanceof HTMLElement) || event.target !== content) return;
  queueMicrotask(() => {
    if (content.isConnected && root.activeElement === content) (content.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') || content.querySelector<HTMLElement>('[role="option"]:not([data-disabled])'))?.focus({ preventScroll: true });
  });
}
</script>
<template>
  <SelectRoot :model-value="modelValue" :open="resolvedOpen" :disabled="disabled" :name="name" :required="required" :autocomplete="autocomplete" :dir="dir" @update:model-value="update" @update:open="openChanged">
    <SelectTrigger v-bind="$attrs" data-bl2-part="select" :data-welcome="welcome || undefined"><span class="bl2-select-face"><SelectValue :placeholder="placeholder" /><SelectIcon class="bl2-select-chevron" aria-hidden="true"><ChevronDown :size="16" :stroke-width="1.75" /></SelectIcon></span></SelectTrigger>
    <SelectPortal v-if="portalTarget" :to="portalTarget">
      <SelectContent position="popper" :body-lock="surface === 'page'" :inert="!resolvedOpen" :side-offset="6" :collision-padding="12" data-bl2-part="select-content" @keydown.capture="navigateClosed" @focusin="focusClosedEntry" @escape-key-down="emit('escapeKeyDown', $event)" @pointer-down-outside="emit('pointerDownOutside', $event)" @close-auto-focus="restoreBackground(); emit('closeAutoFocus', $event)">
        <SelectScrollUpButton class="bl2-select-scroll" aria-hidden="true"><ChevronUp :size="16" :stroke-width="1.75" /></SelectScrollUpButton>
        <SelectViewport><SelectGroup><SelectLabel class="bl2-sr-only">{{ placeholder || options.find((option) => option.value === modelValue)?.label || options[0]?.label }}</SelectLabel><SelectItem v-for="option in options" :key="option.value" :value="option.value" :disabled="option.disabled" data-bl2-part="select-item"><SelectItemText>{{ option.label }}</SelectItemText><SelectItemIndicator aria-hidden="true"><Check :size="16" :stroke-width="1.75" /></SelectItemIndicator></SelectItem></SelectGroup></SelectViewport>
        <SelectScrollDownButton class="bl2-select-scroll" aria-hidden="true"><ChevronDown :size="16" :stroke-width="1.75" /></SelectScrollDownButton>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
