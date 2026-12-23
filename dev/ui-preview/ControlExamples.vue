<script setup lang="ts">
import { computed, ref } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlField from "@/components/soft/BlField.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlTextarea from "@/components/soft/BlTextarea.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlCheckbox from "@/components/soft/BlCheckbox.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlChoiceGroup from "@/components/soft/BlChoiceGroup.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import BlStepper from "@/components/soft/BlStepper.vue";
import BlColorField from "@/components/soft/BlColorField.vue";
import { controlWords, type Language } from "./fixtures";
const props = defineProps<{ language: Language; state: string }>();
const text = computed(() => controlWords[props.language]);
const disabled = computed(() => props.state === "disabled");
const error = computed(() => props.state === "error" ? text.value.invalid : undefined);
const label = (normal: string) => props.state === "long" ? `${normal} — ${text.value.longLabel}` : normal;
const endpoint = ref("https://api.example.invalid/v1");
const secret = ref("synthetic-key-0123456789");
const prompt = ref("");
const clicks = ref(0);
const busy = ref(false);
const enabled = ref(false);
const remembered = ref<boolean | "indeterminate">(false);
const selected = ref<string>();
const segment = ref("auto");
const service = ref("openai");
const template = ref("openai");
const edits = ref(0);
const languages = computed(() => [{ value: "en", label: label(text.value.english) }, { value: "zh", label: label(text.value.chinese) }, { value: "ja", label: text.value.unavailable, disabled: true }]);
const segments = computed(() => [{ value: "auto", label: label(text.value.auto) }, { value: "off", label: text.value.off }, { value: "disabled", label: text.value.unavailable, disabled: true }]);
const services = computed(() => [{ value: "openai", label: "OpenAI", description: props.state === "long" ? text.value.longLabel : undefined }, { value: "deepseek", label: "DeepSeek" }, { value: "ollama", label: "Ollama", disabled: true }]);
const opacity = ref(.5);
const timing = ref(0);
const color = ref("#e9c77a");
const changes = ref(0);
const formatPercent = (value: number) => new Intl.NumberFormat(props.language.replace("_", "-"), { style: "percent", maximumFractionDigits: 0 }).format(value);
const formatTime = (value: number) => `${new Intl.NumberFormat(props.language.replace("_", "-"), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)} ${text.value.seconds}`;
</script>
<template>
  <section data-testid="controls" :aria-label="text.title">
    <h2 class="text-bl2-headline-md">{{ text.title }}</h2>
    <div class="control-actions">
      <BlButton v-for="variant in ['primary','secondary','text','danger','icon'] as const" :key="variant" :variant="variant" :disabled="disabled" :aria-label="variant === 'icon' ? text.add : undefined" @click="clicks++"><span v-if="variant === 'icon'" aria-hidden="true">+</span><template v-else>{{ label(text.action) }}</template></BlButton>
      <BlButton :busy="busy" :disabled="disabled" @click="busy = true">{{ busy ? text.saving : text.save }}</BlButton>
      <BlButton as-child variant="text" :disabled="disabled" @click.prevent="clicks++"><a href="#soft-controls">{{ text.details }}</a></BlButton>
      <output data-testid="button-count">{{ clicks }}</output>
    </div>
    <BlField v-slot="{ control }" :label="label(text.endpoint)" :hint="text.hint" :error="error"><BlInput v-model="endpoint" v-bind="control" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="text.secret" :hint="text.private"><BlInput v-model="secret" v-bind="control" type="password" :disabled="disabled" :show-label="text.show" :hide-label="text.hide" /></BlField>
    <BlField v-slot="{ control }" :label="text.readonly"><BlInput model-value="model/read-only-value" v-bind="control" readonly /></BlField>
    <BlField v-slot="{ control }" :label="label(text.prompt)" :error="error"><BlTextarea v-model="prompt" v-bind="control" :disabled="disabled" rows="3" /></BlField>
    <BlField v-slot="{ control }" :label="label(text.enabled)" :error="error"><BlSwitch v-model="enabled" v-bind="control" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="label(text.remember)" :error="error"><BlCheckbox v-model="remembered" v-bind="control" :disabled="disabled">{{ label(text.remember) }}</BlCheckbox></BlField>
    <BlField v-slot="{ control }" :label="label(text.language)" :error="error"><BlSelect v-model="selected" v-bind="control" :options="languages" :placeholder="text.choose" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="text.defaultMode" :error="error"><BlSegmented v-model="segment" v-bind="control" :options="segments" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="text.service" :error="error"><BlChoiceGroup v-model="service" v-bind="control" :options="services" :disabled="disabled"><template #action="{ option }"><BlButton variant="text" :disabled="disabled || option.disabled" :aria-label="`${text.edit} ${option.label}`" @click="edits++">{{ text.edit }}</BlButton></template></BlChoiceGroup></BlField>
    <BlField v-slot="{ control }" :label="text.template" :error="error"><BlChoiceGroup v-model="template" v-bind="control" variant="tile" :options="services" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="label(text.opacity)" :error="error"><BlSlider v-model="opacity" v-bind="control" :min="0" :max="1" :step=".1" :format-value="formatPercent" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="label(text.timing)" :error="error"><BlStepper v-model="timing" v-bind="control" :min="-.2" :max=".2" :step=".1" :format-value="formatTime" :decrease-label="`${text.timing}: ${text.decrease}`" :increase-label="`${text.timing}: ${text.increase}`" :disabled="disabled" /></BlField>
    <BlField v-slot="{ control }" :label="label(text.color)" :error="error"><BlColorField v-model="color" v-bind="control" :disabled="disabled" @update:model-value="changes++" /></BlField>
    <output data-testid="numeric-values">{{ opacity }}|{{ timing }}|{{ color }}|{{ changes }}</output>
    <output data-testid="selection-values">{{ enabled }}|{{ remembered }}|{{ selected }}|{{ segment }}|{{ service }}|{{ edits }}</output>
  </section>
</template>
<style scoped>
section { display: grid; gap: 16px; min-width: 0; }
.control-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
</style>
