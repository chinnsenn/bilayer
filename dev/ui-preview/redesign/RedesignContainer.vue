<script setup lang="ts">
import { ref, watch } from "vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import AppearancePlanA from "./AppearancePlanA.vue";
import AppearancePlanB from "./AppearancePlanB.vue";
import DataPageRedesign from "./DataPageRedesign.vue";
import AiPageRedesign from "./AiPageRedesign.vue";

const props = defineProps<{
  subtab?: string;
}>();

const emit = defineEmits<{
  "update:subtab": [value: string];
}>();

const query = new URLSearchParams(location.search);
const querySubtab = ["appearance-a", "appearance-b", "data", "ai"].includes(query.get("subtab") ?? "")
  ? (query.get("subtab") as string)
  : "appearance-a";

const activeSubtab = ref<string>(props.subtab ?? querySubtab);

watch(() => props.subtab, (val) => {
  if (val && val !== activeSubtab.value) {
    activeSubtab.value = val;
  }
});

watch(activeSubtab, (subtab) => {
  const url = new URL(location.href);
  url.searchParams.set("subtab", subtab);
  history.replaceState(null, "", url);
  emit("update:subtab", subtab);
  if (typeof window !== "undefined" && window.parent && window.parent !== window) {
    window.parent.postMessage({ type: "subtab-change", subtab }, "*");
  }
});

const subtabOptions = [
  { value: "appearance-a", label: "外观方案 A (左右分栏/吸顶)" },
  { value: "appearance-b", label: "外观方案 B (吸顶/分步标签)" },
  { value: "data", label: "数据页 (缓存置顶/诊断折叠)" },
  { value: "ai", label: "AI 页 (观众风格/提示词折叠)" },
];
</script>

<template>
  <div class="grid gap-6">
    <!-- 原型二级导航栏 -->
    <header class="flex flex-wrap items-center justify-between gap-4 border-b border-bl2-rule pb-4">
      <div class="grid gap-1">
        <div class="flex items-center gap-2">
          <h1 class="text-bl2-headline-md font-bold text-bl2-fg">Bilayer UX 原型重构实验场</h1>
          <span class="rounded bg-bl2-action-fg/10 px-2 py-0.5 text-xs font-mono font-bold text-bl2-action-fg">
            审计 B 批原型
          </span>
        </div>
        <p class="text-xs text-bl2-muted">
          严格遵循 soft 组件体系与真实令牌，纯响应式假数据驱动，不碰任何生产状态。
        </p>
      </div>

      <!-- 子视图切换分段器 -->
      <BlSegmented
        :model-value="activeSubtab"
        :options="subtabOptions"
        class="max-w-full"
        @update:model-value="activeSubtab = $event"
      />
    </header>

    <!-- 原型子页面插槽 -->
    <main class="min-w-0">
      <AppearancePlanA v-if="activeSubtab === 'appearance-a'" />
      <AppearancePlanB v-else-if="activeSubtab === 'appearance-b'" />
      <DataPageRedesign v-else-if="activeSubtab === 'data'" />
      <AiPageRedesign v-else-if="activeSubtab === 'ai'" />
    </main>
  </div>
</template>
