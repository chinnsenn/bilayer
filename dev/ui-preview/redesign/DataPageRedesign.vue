<script setup lang="ts">
import { computed, ref, type ComponentPublicInstance } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlInput from "@/components/soft/BlInput.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlTag from "@/components/soft/BlTag.vue";
import { AUDIT_NOTES } from "./types";

const audit = AUDIT_NOTES.dataPage;

// 缓存模拟状态
const cacheMode = ref<"local" | "session">("local");
const cacheRetention = ref("30");
const cacheQuota = ref("100");
const cacheBytes = ref(18420000); // 约 18.4 MB
const videoCount = ref(12);
const subtitleCount = ref(3450);
const clearDialogOpen = ref(false);
const clearTrigger = ref<ComponentPublicInstance>();

// 诊断模拟状态
const recordEnabled = ref(true);
const advancedEnabled = ref(false);
const filterCategory = ref("all");
const searchQuery = ref("");
const diagnosticsExpanded = ref(false);
const selectedRecordId = ref<string | null>(null);

const formattedBytes = computed(() => {
  if (cacheBytes.value <= 0) return "0 B";
  const mb = (cacheBytes.value / (1024 * 1024)).toFixed(1);
  return `${mb} MB`;
});

function confirmClearCache(): void {
  cacheBytes.value = 0;
  videoCount.value = 0;
  subtitleCount.value = 0;
  clearDialogOpen.value = false;
}

interface SyntheticRecord {
  id: string;
  time: string;
  kind: "translate" | "ruby";
  provider: string;
  model: string;
  duration: string;
  status: "ok" | "error";
  statusText: string;
  sourceText: string;
  targetText: string;
}

const records: SyntheticRecord[] = [
  {
    id: "req_1089",
    time: "10:42:15",
    kind: "translate",
    provider: "OpenAI 兼容",
    model: "gpt-4o-mini",
    duration: "1.1s",
    status: "ok",
    statusText: "200 OK",
    sourceText: "We still have three days. We can't give up.",
    targetText: "我们还有三天时间，不能放弃。",
  },
  {
    id: "req_1088",
    time: "10:41:58",
    kind: "ruby",
    provider: "内置分词",
    model: "kuromoji-lexicon",
    duration: "0.2s",
    status: "ok",
    statusText: "200 本地完成",
    sourceText: "我々にはまだ三日ある。",
    targetText: "我々[われわれ]にはまだ三日[みっか]ある。",
  },
  {
    id: "req_1087",
    time: "10:40:32",
    kind: "translate",
    provider: "DeepSeek",
    model: "deepseek-chat",
    duration: "1.4s",
    status: "ok",
    statusText: "200 OK",
    sourceText: "Even if the situation appears desperate...",
    targetText: "即使当前局势看似严峻…",
  },
  {
    id: "req_1086",
    time: "10:38:12",
    kind: "translate",
    provider: "Claude",
    model: "claude-3-5-haiku",
    duration: "3.2s",
    status: "error",
    statusText: "429 速率限制",
    sourceText: "Speed is crucial for real-time streaming.",
    targetText: "请求失败，触发限流。",
  },
];

const filteredRecords = computed(() => {
  return records.filter((r) => {
    if (filterCategory.value !== "all" && r.kind !== filterCategory.value) {
      if (filterCategory.value === "error" && r.status !== "error") return false;
      if (filterCategory.value !== "error") return false;
    }
    if (!searchQuery.value) return true;
    const q = searchQuery.value.toLowerCase();
    return r.model.toLowerCase().includes(q) || r.sourceText.toLowerCase().includes(q);
  });
});

const selectedRecord = computed(() => {
  return records.find((r) => r.id === selectedRecordId.value) ?? null;
});
</script>

<template>
  <div class="mx-auto grid w-full max-w-3xl gap-6">
    <!-- 顶部审计解决说明与取舍 -->
    <div class="rounded-bl2-lg border border-bl2-control-border bg-bl2-surface p-4 shadow-bl2-surface">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-bl2-rule pb-2.5">
        <h2 class="text-bl2-title font-bold text-bl2-fg">{{ audit.title }}</h2>
        <div class="flex items-center gap-1.5">
          <span
            v-for="id in audit.solvedIds"
            :key="id"
            class="rounded bg-bl2-action-fg/10 px-2 py-0.5 text-xs font-mono font-bold text-bl2-action-fg"
          >
            {{ id }}
          </span>
        </div>
      </div>
      <p class="pt-2 text-sm text-bl2-fg leading-relaxed">{{ audit.summary }}</p>
      <ul class="grid gap-1 pt-2 text-xs text-bl2-muted">
        <li v-for="(point, idx) in audit.tradeoffs" :key="idx" class="flex items-start gap-1.5">
          <span class="text-bl2-action-fg font-bold">▪</span>
          <span>{{ point }}</span>
        </li>
      </ul>
    </div>

    <!-- 首部卡片：缓存管理（恒定置顶，永不被诊断挤占） -->
    <BlCard title="缓存管理">
      <!-- 统一术语指标展示：统一使用“视频” -->
      <div class="grid grid-cols-3 gap-3 rounded-bl2-md bg-bl2-surface p-3 ring-1 ring-bl2-rule">
        <div class="flex flex-col gap-0.5">
          <span class="text-xs text-bl2-muted">缓存占用</span>
          <span class="text-lg font-bold font-mono text-bl2-fg">{{ formattedBytes }}</span>
        </div>
        <div class="flex flex-col gap-0.5">
          <span class="text-xs text-bl2-muted">已缓存视频</span>
          <span class="text-lg font-bold font-mono text-bl2-fg">{{ videoCount }} 部视频</span>
        </div>
        <div class="flex flex-col gap-0.5">
          <span class="text-xs text-bl2-muted">总字幕行数</span>
          <span class="text-lg font-bold font-mono text-bl2-fg">{{ subtitleCount }} 条</span>
        </div>
      </div>

      <!-- 缓存配置行 -->
      <BlSettingRow label="保存方式" hint="本机缓存跨标签页保留；会话缓存关闭浏览器后清空">
        <template #control>
          <BlSegmented
            :model-value="cacheMode"
            :options="[
              { value: 'local', label: '本机持久' },
              { value: 'session', label: '浏览器会话' },
            ]"
            @update:model-value="cacheMode = ($event as 'local' | 'session')"
          />
        </template>
      </BlSettingRow>

      <template v-if="cacheMode === 'local'">
        <BlSettingRow label="自动保留天数">
          <template #control>
            <BlSelect
              :model-value="cacheRetention"
              :options="[
                { value: '7', label: '7 天' },
                { value: '30', label: '30 天' },
                { value: '90', label: '90 天' },
                { value: 'forever', label: '不自动删除' },
              ]"
              @update:model-value="cacheRetention = $event"
            />
          </template>
        </BlSettingRow>

        <BlSettingRow label="最大容量限制">
          <template #control>
            <BlSelect
              :model-value="cacheQuota"
              :options="[
                { value: '50', label: '50 MB' },
                { value: '100', label: '100 MB' },
                { value: '500', label: '500 MB' },
                { value: 'unlimited', label: '不限制' },
              ]"
              @update:model-value="cacheQuota = $event"
            />
          </template>
        </BlSettingRow>
      </template>

      <!-- 清除全部缓存入口 -->
      <div class="pt-2 flex items-center justify-between border-t border-bl2-rule">
        <p class="text-xs text-bl2-muted">清除缓存不会删除 API 密钥或诊断日志</p>
        <BlButton
          ref="clearTrigger"
          variant="secondary"
          :disabled="cacheBytes === 0"
          @click="clearDialogOpen = true"
        >
          清除全部缓存
        </BlButton>
      </div>
    </BlCard>

    <!-- 危险操作确认对话框 -->
    <BlConfirmDialog
      :open="clearDialogOpen"
      title="清除全部字幕缓存？"
      :description="`将删除本机保存的 ${videoCount} 部视频共 ${subtitleCount} 条字幕缓存。下次观看时将重新从网络或 AI 获取。`"
      confirm-label="确定清除"
      cancel-label="取消"
      :trigger="clearTrigger?.$el"
      @update:open="clearDialogOpen = $event"
      @confirm="confirmClearCache"
    />

    <!-- 第二卡片：诊断排查（面向排错进阶用户，收拢折叠） -->
    <BlCard title="排查与诊断记录">
      <!-- 基础开关：始终保留在卡片头部 -->
      <BlSettingRow label="记录请求报文" hint="记录保存在本机且未加密，包含字幕正文、API key 与自定义头原值">
        <template #control>
          <BlSwitch :model-value="recordEnabled" @update:model-value="recordEnabled = $event" />
        </template>
      </BlSettingRow>

      <BlSettingRow label="高级诊断模式" hint="展开原始请求参数、响应报文与日志；导出含凭证，分享前自行处理">
        <template #control>
          <BlSwitch :model-value="advancedEnabled" @update:model-value="advancedEnabled = $event" />
        </template>
      </BlSettingRow>

      <!-- 独立折叠区：长记录列表仅在此内部展现，绝不下推缓存卡片 -->
      <div class="pt-2">
        <BlDisclosure
          :open="diagnosticsExpanded"
          label="查看最近 7 天请求记录（共 28 条）"
          @update:open="diagnosticsExpanded = $event"
        >
          <div class="grid gap-3 pt-3">
            <!-- 工具栏：分类筛选与搜索 -->
            <div class="flex flex-wrap items-center justify-between gap-2">
              <BlSegmented
                :model-value="filterCategory"
                :options="[
                  { value: 'all', label: '全部' },
                  { value: 'translate', label: '翻译' },
                  { value: 'ruby', label: '注音' },
                  { value: 'error', label: '异常' },
                ]"
                @update:model-value="filterCategory = $event"
              />
              <div class="flex items-center gap-2">
                <BlInput
                  v-model="searchQuery"
                  placeholder="搜索模型或文本…"
                  class="w-48 text-xs"
                />
                <BlButton variant="secondary" size="sm">导出</BlButton>
                <BlButton variant="secondary" size="sm">清空</BlButton>
              </div>
            </div>

            <!-- 请求列表 -->
            <div class="grid gap-1.5 max-h-72 overflow-y-auto pr-1">
              <div
                v-for="rec in filteredRecords"
                :key="rec.id"
                role="button"
                tabindex="0"
                class="flex cursor-pointer items-center justify-between rounded-bl2-sm border p-2.5 text-xs transition-colors"
                :class="selectedRecordId === rec.id
                  ? 'ring-1 ring-bl2-action-fg bg-bl2-action-fg/5 border-bl2-action-fg'
                  : 'border-bl2-control-border bg-bl2-surface hover:border-bl2-action-fg'"
                @click="selectedRecordId = selectedRecordId === rec.id ? null : rec.id"
              >
                <div class="flex items-center gap-2">
                  <span class="font-mono text-bl2-muted">{{ rec.time }}</span>
                  <BlTag :variant="rec.kind === 'translate' ? 'mono' : 'neutral'">
                    {{ rec.kind === 'translate' ? '翻译' : '注音' }}
                  </BlTag>
                  <span class="font-bold text-bl2-fg">{{ rec.model }}</span>
                  <span class="truncate max-w-[200px] text-bl2-muted">{{ rec.sourceText }}</span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="font-mono text-bl2-muted">{{ rec.duration }}</span>
                  <span
                    class="font-mono font-bold"
                    :class="rec.status === 'ok' ? 'text-bl2-success' : 'text-bl2-error'"
                  >
                    {{ rec.statusText }}
                  </span>
                </div>
              </div>
            </div>

            <!-- 展开详情面板 -->
            <div
              v-if="selectedRecord"
              class="rounded-bl2-md border border-bl2-control-border bg-bl2-surface p-3 text-xs grid gap-2"
            >
              <div class="flex items-center justify-between border-b border-bl2-rule pb-1.5">
                <span class="font-bold font-mono text-bl2-fg">详情：{{ selectedRecord.id }}</span>
                <span class="text-bl2-muted">耗时 {{ selectedRecord.duration }}</span>
              </div>
              <div class="grid gap-1">
                <span class="text-bl2-muted font-bold">原文输入：</span>
                <p class="font-mono bg-bl2-canvas p-1.5 rounded">{{ selectedRecord.sourceText }}</p>
              </div>
              <div class="grid gap-1">
                <span class="text-bl2-muted font-bold">响应译文：</span>
                <p class="font-mono bg-bl2-canvas p-1.5 rounded">{{ selectedRecord.targetText }}</p>
              </div>
            </div>
          </div>
        </BlDisclosure>
      </div>
    </BlCard>
  </div>
</template>
