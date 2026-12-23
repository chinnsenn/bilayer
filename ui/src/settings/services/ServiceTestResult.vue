<script setup lang="ts">
import { computed } from "vue";
import { useTranslation } from "i18next-vue";
import FailureLog from "../FailureLog.vue";
import type { ConnectionTestCopy } from "./diagnostics";

const props = defineProps<{ result: ConnectionTestCopy }>();
const { t } = useTranslation();
// 失败时 $1 是原因文案，成功时 $1 是秒数（不足 100ms 统一显示 "< 0.1"）；两者都经同一占位符注入。
const message = computed(() => {
  const raw = props.result.reasonKey ? t(props.result.reasonKey) : props.result.args?.[0];
  const value = !props.result.reasonKey && raw === "0.0" ? "< 0.1" : raw;
  return t(props.result.key, value === undefined ? {} : { p1: value });
});
</script>

<template>
  <div class="service-test">
    <div class="bl2-notice service-test-notice" data-bl2-part="notice" :data-state="result.state">
      <svg
        v-if="result.state === 'success'"
        class="bl2-notice-icon"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
      <svg
        v-else-if="result.state === 'warning'"
        class="bl2-notice-icon"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </svg>
      <svg
        v-else
        class="bl2-notice-icon"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="12" x2="12" y1="8" y2="12" />
        <line x1="12" x2="12.01" y1="16" y2="16" />
      </svg>
      <p
        class="bl2-notice-message service-test-result"
        :data-state="result.state"
        :role="result.state === 'error' ? 'alert' : 'status'"
        :aria-live="result.state === 'error' ? undefined : 'polite'"
        aria-atomic="true"
      >{{ message }}</p>
    </div>
    <FailureLog v-if="result.state === 'error' && result.trace" :trace="result.trace" />
  </div>
</template>

<style scoped>
.service-test {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.service-test-notice {
  justify-content: flex-start;
  flex-wrap: nowrap;
  align-items: flex-start;
}
.service-test-notice .bl2-notice-icon {
  margin-top: 2px;
}
.service-test-result {
  margin: 0;
  font-weight: 700;
}
</style>
