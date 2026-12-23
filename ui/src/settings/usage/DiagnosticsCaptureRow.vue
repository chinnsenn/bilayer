<script setup lang="ts">
import { useTranslation } from "i18next-vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";

defineProps<{ enabled: boolean; known: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
const { t } = useTranslation();
</script>

<template>
  <BlSettingRow
    :label='t("diagnosticsCaptureRawTitle")'
    :hint='t("diagnosticsCaptureRawHint")'
  >
    <template #control="{ describedBy }">
      <BlSwitch
        :model-value="enabled"
        :disabled="!known"
        :aria-label='t("diagnosticsCaptureRawTitle")'
        :aria-describedby="describedBy"
        @update:model-value="emit('update:modelValue', $event)"
      />
    </template>
  </BlSettingRow>
</template>
