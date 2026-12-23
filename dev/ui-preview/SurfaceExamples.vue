<script setup lang="ts">
import { computed, ref, type ComponentPublicInstance } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlDialog from "@/components/soft/BlDialog.vue";
import BlTooltip from "@/components/soft/BlTooltip.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlTabs from "@/components/soft/BlTabs.vue";
import BlTag from "@/components/soft/BlTag.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlField from "@/components/soft/BlField.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlTextarea from "@/components/soft/BlTextarea.vue";
import { controlWords, surfaceWords, type Language } from "./fixtures";
const props = defineProps<{ language: Language; state: string; video?: boolean }>();
const text = computed(() => surfaceWords[props.language]);
const fields = computed(() => controlWords[props.language]);
const endpoint = ref("https://api.example.invalid/v1");
const secret = ref("synthetic-key");
const style = ref("");
const disabled = computed(() => props.state === "disabled");
const opened = ref(false);
const expanded = ref(false);
const tab = ref("raw");
const confirmation = ref(false);
const confirmTrigger = ref<ComponentPublicInstance>();
const failure = ref(false);
const attempts = ref(0);
const checking = ref(false);
const result = ref<"idle" | "running" | "success">("idle");
const items = computed(() => [
  { value: "raw", label: text.value.raw },
  { value: "json", label: text.value.json },
  { value: "disabled", label: text.value.unavailable, disabled: true },
]);
const tagLabels = computed(() => ({
  neutral: text.value.success,
  success: text.value.success,
  warning: text.value.warning,
  error: text.value.error,
  mono: text.value.success,
}));
const resultLabels = computed(() => ({ idle: text.value.idle, running: text.value.running, success: text.value.success }));
function confirm() {
  attempts.value++;
  failure.value = true;
}
async function check() {
  checking.value = true;
  result.value = "running";
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 300);
  });
  checking.value = false;
  result.value = "success";
}
</script>
<template>
  <section data-testid="surface-examples" class="surfaces" :aria-label="text.title">
    <h2 class="text-bl2-headline-md">{{ text.title }}</h2>
    <BlCard :title="text.dialog">
      <BlSettingRow :label="text.row" :hint="state === 'long' ? text.long : text.rowHint">
        <template #control>
          <BlTag>OpenAI</BlTag>
        </template>
      </BlSettingRow>
      <div class="tags">
        <BlTag
          v-for="variant in ['neutral', 'success', 'warning', 'error', 'mono'] as const"
          :key="variant"
          :variant="variant"
        >
          {{ tagLabels[variant] }}
        </BlTag>
      </div>
      <BlDisclosure v-model:open="expanded" :label="text.details" :disabled="disabled">
        <BlButton data-testid="disclosed-action">{{ text.hidden }}</BlButton>
      </BlDisclosure>
      <BlTabs v-model="tab" :items="items" :aria-label="text.details">
        <template #raw>
          <p data-testid="raw-panel">{{ state === 'long' ? text.long : text.description }}</p>
        </template>
        <template #json>
          <pre data-testid="json-panel">{{ '{ "fixture": true }' }}</pre>
        </template>
      </BlTabs>
      <BlTooltip :text="text.tooltip">
        <template #trigger>
          <BlButton :disabled="disabled" data-testid="tooltip-trigger">{{ text.hint }}</BlButton>
        </template>
      </BlTooltip>
      <p v-if="disabled">{{ text.tooltip }}</p>
      <BlDialog
        v-if="!video"
        v-model:open="opened"
        :title="text.dialog"
        :description="text.description"
        :close-label="text.close"
        :disabled="disabled"
      >
        <template #trigger>
          <BlButton data-testid="dialog-trigger">{{ text.open }}</BlButton>
        </template>
        <BlField v-slot="{ control }" :label="fields.secret" :hint="fields.private">
          <BlInput
            v-model="secret"
            v-bind="control"
            type="password"
            :show-label="fields.show"
            :hide-label="fields.hide"
          />
        </BlField>
        <BlField v-slot="{ control }" :label="fields.endpoint" :hint="fields.hint">
          <BlInput v-model="endpoint" v-bind="control" />
        </BlField>
        <BlField v-slot="{ control }" :label="fields.prompt">
          <BlTextarea v-model="style" v-bind="control" rows="4" />
        </BlField>
        <p v-if="state === 'long'">{{ text.long }}</p>
        <template #footer>
          <BlButton @click="opened = false">{{ text.cancel }}</BlButton>
          <BlButton variant="primary" @click="opened = false">{{ fields.save }}</BlButton>
        </template>
      </BlDialog>
    </BlCard>
    <BlNotice :state="result" :message="resultLabels[result]">
      <template #action>
        <BlButton :disabled="disabled" :busy="checking" @click="check">{{ text.run }}</BlButton>
      </template>
    </BlNotice>
    <BlNotice
      v-for="item in ['warning', 'error', 'empty'] as const"
      :key="item"
      :state="item"
      :message="text[item]"
      :announce="false"
    />
    <template v-if="!video">
      <BlButton
        ref="confirmTrigger"
        :disabled="disabled"
        data-testid="confirm-trigger"
        @click="confirmation = true"
      >
        {{ text.clear }}
      </BlButton>
      <BlConfirmDialog
        v-model:open="confirmation"
        :title="text.clear"
        :description="text.description"
        :confirm-label="text.confirm"
        :cancel-label="text.cancel"
        :error="failure || state === 'error' ? text.error : undefined"
        :trigger="confirmTrigger?.$el"
        @confirm="confirm"
      />
    </template>
    <output data-testid="confirm-attempts">{{ attempts }}</output>
  </section>
</template>
<style scoped>
.surfaces {
  display: grid;
  gap: 16px;
  min-width: 0;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
