<!--
[INPUT]: 共享风格指令解析、界面译文与设置写入反馈。
[OUTPUT]: 折叠的风格草稿编辑器、字节校验和保存/恢复行为。
[POS]: AI 默认偏好中的上下文/风格折叠区；不拥有术语表设置。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<!-- 超限时拦截 Escape 和离页，防止未保存的草稿静默丢失。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlTag from "@/components/soft/BlTag.vue";
import BlTextarea from "@/components/soft/BlTextarea.vue";
import { useSettingsContext } from "../context";
import { resolveTranslationStyleGuide } from "../../../../extension/src/settingsDefaults";
import { isFollowingDefault, STYLE_GUIDE_MAX, storedValueFor, styleBytes } from "./styleGuide";

defineProps<{ embedded?: boolean; label?: string; hint?: string }>();
const { t } = useTranslation();
const { store } = useSettingsContext();
const stored = computed(() => store.settings.value?.aiStyleGuide ?? "");
const text = ref(resolveTranslationStyleGuide(stored.value));
const bytes = computed(() => styleBytes(text.value));
const invalid = computed(() => bytes.value > STYLE_GUIDE_MAX);
const atDefault = computed(() => isFollowingDefault(stored.value) && storedValueFor(text.value) === "");
const describedBy = computed(() => [invalid.value ? "ai-style-error" : "", "ai-style-counter"].filter(Boolean).join(" "));
// 本地改动后不再被存储变化（例如写入失败回滚）覆盖，用户手写的内容留在编辑框里等重试
let local = false;
let pendingCommit: Promise<void> | null = null;
let pendingText = "";
watch(stored, (value) => {
  if (!local) text.value = resolveTranslationStyleGuide(value);
});

function update(value: string): void {
  local = true;
  text.value = value;
}
async function commit(): Promise<void> {
  if (pendingCommit) {
    const inFlight = pendingCommit;
    const inFlightText = pendingText;
    await inFlight;
    if (local && text.value !== inFlightText) return commit();
    return;
  }
  const draft = text.value;
  const next = storedValueFor(draft);
  if (next === null) return;
  if (next === stored.value) {
    local = false;
    text.value = resolveTranslationStyleGuide(next);
    return;
  }
  pendingText = draft;
  pendingCommit = store.apply({ aiStyleGuide: next }).then((saved) => {
    if (saved && text.value === draft) {
      local = false;
      text.value = resolveTranslationStyleGuide(next);
    }
  }).finally(() => { pendingCommit = null; pendingText = ""; });
  return pendingCommit;
}
function flushDirty(): void {
  if (local) void commit();
}
function onEscape(event: KeyboardEvent): void {
  if (local && invalid.value) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  flushDirty();
}
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!local) return;
  if (invalid.value) {
    event.preventDefault();
    event.returnValue = "";
    return;
  }
  flushDirty();
}
function restoreDefault(): void {
  local = false;
  text.value = resolveTranslationStyleGuide("");
  void store.apply({ aiStyleGuide: "" });
}
onMounted(() => {
  if (typeof window !== "undefined") window.addEventListener("beforeunload", onBeforeUnload);
});
onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("beforeunload", onBeforeUnload);
  flushDirty();
});
</script>

<template>
  <component :is="embedded ? 'div' : BlCard" v-if="store.settings.value" class="ai-style-card">
    <BlDisclosure
      class="ai-disclosure ai-prompt"
      :label="label ?? t('sectionAiPrompt')"
      :hint="hint ?? t('aiStyleDisclosureHint')"
      @keydown.esc="onEscape"
    >
      <template v-if="!embedded" #summary>
        <BlTag :variant="atDefault ? 'mono' : 'accent'">
          {{ atDefault ? t("aiStyleBytes", { p1: String(bytes) }) : t("presetCustom") }}
        </BlTag>
      </template>
      <slot />
      <div :class="{ 'ai-style-embedded': embedded }">
        <label v-if="embedded" class="ai-style-label" for="ai-style-guide">{{ t('sectionAiPrompt') }}</label>
        <BlTextarea
          id="ai-style-guide"
          class="ai-style-text"
          :model-value="text"
          :aria-label="t('sectionAiPrompt')"
          :aria-invalid="invalid || undefined"
          :aria-describedby="describedBy"
          @update:model-value="update"
          @blur="commit"
        />
        <p v-if="invalid" id="ai-style-error" class="ai-style-error" role="alert">
          {{ t("aiStyleTooLong", { p1: String(STYLE_GUIDE_MAX) }) }}
        </p>
        <div class="ai-style-footer">
          <span id="ai-style-counter" class="ai-style-bytes" :class="{ 'is-invalid': invalid }">
            {{ t("aiStyleBytes", { p1: String(bytes) }) }}
          </span>
          <BlButton type="button" variant="secondary" size="sm" :disabled="atDefault" @click="restoreDefault">
            {{ t("aiStyleRestore") }}
          </BlButton>
        </div>
      </div>
    </BlDisclosure>
  </component>
</template>

<style scoped>
.ai-style-embedded {
  border-top: 1px solid var(--bl2-rule);
  padding-block-start: 12px;
}
.ai-style-label {
  display: block;
  margin-bottom: 6px;
  color: var(--bl2-fg);
  font-size: 14px;
  font-weight: 700;
  line-height: 1.45;
}
.ai-style-text {
  width: 100%;
  min-height: 112px;
  resize: vertical;
}
.ai-style-error {
  margin: 6px 0 0;
  color: var(--bl2-status-error-fg);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ai-style-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 8px;
}
.ai-style-bytes {
  color: var(--bl2-muted);
  font: var(--bl2-ref-mono-size) / var(--bl2-ref-mono-leading) var(--bl2-font-mono);
}
.ai-style-bytes.is-invalid {
  color: var(--bl2-status-error-fg);
}
</style>
