<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from "reka-ui";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ modelValue?: string; defaultValue?: string; items: readonly { value: string; label: string; disabled?: boolean }[]; orientation?: "horizontal" | "vertical"; activationMode?: "automatic" | "manual"; unmountOnHide?: boolean }>(), { orientation: "horizontal", activationMode: "automatic", unmountOnHide: true });
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
// 非受控时把选中项保持在有效且可用的 tab 上；异步更换选项不会让内容面板消失。
const internalValue = ref(props.defaultValue ?? props.items.find((item) => !item.disabled)?.value);
const selectedValue = computed(() => props.modelValue ?? internalValue.value);
watch(() => props.items, (items) => {
  if (props.modelValue !== undefined) return;
  if (items.some((item) => item.value === internalValue.value && !item.disabled)) return;
  internalValue.value = items.find((item) => !item.disabled)?.value;
}, { deep: true, immediate: true, flush: "post" });
function update(value: string | number) {
  if (typeof value !== "string" || value === selectedValue.value) return;
  if (props.modelValue === undefined) internalValue.value = value;
  emit("update:modelValue", value);
}
</script>
<template>
  <TabsRoot :model-value="selectedValue" :orientation="orientation" :activation-mode="activationMode" :unmount-on-hide="unmountOnHide" class="bl2-tabs" data-bl2-part="tabs" @update:model-value="update">
    <TabsList v-bind="$attrs" class="bl2-tab-list"><TabsTrigger v-for="item in items" :key="item.value" :value="item.value" :disabled="item.disabled" class="bl2-tab"><span class="bl2-tab-face">{{ item.label }}</span></TabsTrigger></TabsList>
    <TabsContent v-for="item in items" :key="item.value" :value="item.value" class="bl2-tab-panel"><slot :name="item.value" /></TabsContent>
  </TabsRoot>
</template>
