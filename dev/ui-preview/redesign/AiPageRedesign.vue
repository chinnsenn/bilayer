<script setup lang="ts">
import { computed, ref } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlTag from "@/components/soft/BlTag.vue";
import BlTextarea from "@/components/soft/BlTextarea.vue";
import { AI_STYLE_PRESETS, AUDIT_NOTES } from "./types";

const audit = AUDIT_NOTES.aiPage;

// 语言偏好状态
const myLanguage = ref("zh_CN");
const secondSubtitleMode = ref("auto");

const languageOptions = [
  { value: "zh_CN", label: "中文（简体）" },
  { value: "zh_TW", label: "中文（繁體）" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

// 翻译风格状态
const selectedPresetId = ref("natural");
const customPrompt = ref(AI_STYLE_PRESETS[0]!.prompt);
const promptExpanded = ref(false);

const currentPreset = computed(() => {
  return AI_STYLE_PRESETS.find((p) => p.id === selectedPresetId.value) ?? null;
});

function selectPreset(id: string): void {
  selectedPresetId.value = id;
  const target = AI_STYLE_PRESETS.find((p) => p.id === id);
  if (target) {
    customPrompt.value = target.prompt;
  }
}

function onCustomInput(): void {
  // 当用户手动修改文本框内容时，标记为自定义
  const matched = AI_STYLE_PRESETS.find((p) => p.prompt.trim() === customPrompt.value.trim());
  if (matched) {
    selectedPresetId.value = matched.id;
  } else {
    selectedPresetId.value = "custom";
  }
}

function restoreDefaultPrompt(): void {
  selectPreset("natural");
}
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

    <!-- 卡片 1：语言偏好（严格落地一句话说明，解决 UI-08） -->
    <BlCard title="语言与偏好">
      <BlSettingRow
        label="我的语言"
        hint="它同时决定自动补哪一种字幕、AI 翻译成哪种语言。"
      >
        <template #control>
          <div class="w-56 max-w-full">
            <BlSelect
              :model-value="myLanguage"
              :options="languageOptions"
              @update:model-value="myLanguage = $event"
            />
          </div>
        </template>
      </BlSettingRow>

      <BlSettingRow
        label="第二字幕默认行为"
        hint="第一字幕不是我的语言时，自动补上一行"
      >
        <template #control>
          <BlSegmented
            :model-value="secondSubtitleMode"
            :options="[
              { value: 'auto', label: '自动开启' },
              { value: 'off', label: '默认关闭' },
            ]"
            @update:model-value="secondSubtitleMode = $event"
          />
        </template>
      </BlSettingRow>
    </BlCard>

    <!-- 卡片 2：面向观众的翻译风格（解决 UI-07，分层设计） -->
    <BlCard title="翻译风格">
      <p class="text-xs text-bl2-muted pb-1">
        根据影视剧类型与个人喜好选择翻译风格。无需理解复杂的技术提示词。
      </p>

      <!-- 风格预设卡片选择组 -->
      <div class="grid gap-2.5 sm:grid-cols-3">
        <div
          v-for="preset in AI_STYLE_PRESETS"
          :key="preset.id"
          role="button"
          tabindex="0"
          class="flex cursor-pointer flex-col justify-between rounded-bl2-md border p-3 text-left transition-all"
          :class="selectedPresetId === preset.id
            ? 'border-bl2-action-fg bg-bl2-action-fg/5 ring-1 ring-bl2-action-fg shadow-sm'
            : 'border-bl2-control-border bg-bl2-surface hover:border-bl2-fg/40'"
          @click="selectPreset(preset.id)"
          @keydown.enter.space="selectPreset(preset.id)"
        >
          <div class="grid gap-1">
            <div class="flex items-center justify-between">
              <span class="text-sm font-bold text-bl2-fg">{{ preset.title }}</span>
              <span
                v-if="selectedPresetId === preset.id"
                class="h-2 w-2 rounded-full bg-bl2-action-fg"
              />
            </div>
            <span class="text-xs font-medium text-bl2-action-fg">{{ preset.summary }}</span>
            <p class="text-[11px] text-bl2-muted leading-snug pt-1">{{ preset.detail }}</p>
          </div>
        </div>
      </div>

      <!-- 高级：自定义提示词折叠区（默认折叠，解决 UI-07） -->
      <div class="pt-3 border-t border-bl2-rule">
        <BlDisclosure
          :open="promptExpanded"
          label="高级：自定义提示词 (Prompt)"
          @update:open="promptExpanded = $event"
        >
          <div class="grid gap-3 pt-3">
            <p class="text-xs text-bl2-muted leading-relaxed">
              底层系统提示词决定模型具体的输出格式与翻译边界。包含
              <code class="rounded bg-bl2-canvas px-1 font-mono text-[11px]">items[].text</code>、
              <code class="rounded bg-bl2-canvas px-1 font-mono text-[11px]">contextBefore</code> 等协议变量。
              若翻译格式出现异常，可随时恢复为推荐预设。
            </p>

            <BlTextarea
              v-model="customPrompt"
              class="min-h-36 font-mono text-xs leading-relaxed"
              placeholder="输入自定义系统级提示词…"
              @input="onCustomInput"
            />

            <div class="flex items-center justify-between text-xs">
              <span class="text-bl2-muted font-mono">{{ customPrompt.length }} 字符</span>
              <BlButton variant="secondary" size="sm" @click="restoreDefaultPrompt">
                恢复推荐预设提示词
              </BlButton>
            </div>
          </div>
        </BlDisclosure>
      </div>
    </BlCard>

    <!-- 卡片 3：当前服务运行状态（参考展示） -->
    <BlCard title="当前翻译服务">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="text-sm font-bold text-bl2-fg">OpenAI 兼容端点</span>
          <span class="font-mono text-xs text-bl2-muted">gpt-4o-mini</span>
          <BlTag variant="success">已连接</BlTag>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-xs text-bl2-success font-mono font-bold">延迟 1.1s · 适合字幕翻译</span>
          <BlButton variant="secondary" size="sm">切换服务</BlButton>
        </div>
      </div>
    </BlCard>
  </div>
</template>
