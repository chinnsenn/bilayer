<script setup lang="ts">
import { SwitchRoot, SwitchThumb, type SwitchRootProps, useForwardPropsEmits } from "reka-ui";
const props = defineProps<SwitchRootProps<boolean>>();
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
const forwarded = useForwardPropsEmits(props, emit);
</script>
<template><SwitchRoot v-slot="{ checked }" v-bind="forwarded" data-bl2-part="switch"><slot v-if="asChild" :checked="checked" /><span v-else class="bl2-switch-track" aria-hidden="true"><SwitchThumb class="bl2-switch-thumb" /></span></SwitchRoot></template>
