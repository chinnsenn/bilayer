<script setup lang="ts">
import { CheckboxRoot, CheckboxIndicator, type CheckboxRootProps, useForwardPropsEmits } from "reka-ui";
import { Check, Minus } from "@lucide/vue";
const props = defineProps<CheckboxRootProps<boolean>>();
const emit = defineEmits<{ "update:modelValue": [value: boolean | "indeterminate"] }>();
const forwarded = useForwardPropsEmits(props, emit);
</script>
<template><CheckboxRoot v-slot="{ state }" v-bind="forwarded" data-bl2-part="checkbox"><slot v-if="asChild" :state="state" /><template v-else><span class="bl2-checkbox-box" aria-hidden="true"><CheckboxIndicator><Minus v-if="state === 'indeterminate'" :size="14" :stroke-width="1.75" /><Check v-else :size="14" :stroke-width="1.75" /></CheckboxIndicator></span><span><slot /></span></template></CheckboxRoot></template>
