<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlColorField from "@/components/soft/BlColorField.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import AppearanceCanvas from "./AppearanceCanvas.vue";
import type { FontFamilyKey, SampleMode, SubtitleRole, SubtitleStyle } from "./types";
import { AUDIT_NOTES, DEFAULT_PRIMARY_STYLE, DEFAULT_SECONDARY_STYLE } from "./types";

const activeRole = ref<SubtitleRole>("primary");
const sampleMode = ref<SampleMode>("regular");

const primaryStyle = reactive<SubtitleStyle>({ ...DEFAULT_PRIMARY_STYLE });
const secondaryStyle = reactive<SubtitleStyle>({ ...DEFAULT_SECONDARY_STYLE });

const currentStyle = computed(() => (activeRole.value === "primary" ? primaryStyle : secondaryStyle));

const roleOptions = [
  { value: "primary", label: "第一字幕（原文）" },
  { value: "secondary", label: "第二字幕（译文）" },
];

const familyOptions: { value: FontFamilyKey; label: string }[] = [
  { value: "system", label: "系统默认" },
  { value: "sans", label: "无衬线 (Sans)" },
  { value: "serif", label: "衬线 (Serif)" },
  { value: "rounded", label: "圆体 (Rounded)" },
];

const weightOptions = [
  { value: "500", label: "500 · 中等" },
  { value: "600", label: "600 · 半粗" },
  { value: "700", label: "700 · 粗体" },
  { value: "800", label: "800 · 特粗" },
];

function resetCurrentRole(): void {
  const defaults = activeRole.value === "primary" ? DEFAULT_PRIMARY_STYLE : DEFAULT_SECONDARY_STYLE;
  Object.assign(currentStyle.value, defaults);
}

const audit = AUDIT_NOTES.appearanceA;
</script>

<template>
  <div class="grid gap-6">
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

    <!-- 主工作区：宽屏左右分栏，窄屏在单一连续包含块内吸顶 -->
    <div class="block lg:grid lg:grid-cols-[1.1fr_1fr] lg:items-start lg:gap-6">
      <!-- 画板容器：窄屏下在父包含块内 sticky 吸顶，宽屏下在左列 sticky 固定 -->
      <div
        class="sticky top-0 z-20 rounded-b-bl2-lg border-b border-bl2-rule bg-bl2-surface/95 p-3 shadow-md backdrop-blur-md"
        :class="'lg:static lg:z-10 lg:border-none lg:bg-transparent lg:p-0 lg:shadow-none lg:backdrop-blur-none'"
      >
        <div class="grid gap-3 lg:sticky lg:top-4">
          <AppearanceCanvas
            :primary-style="primaryStyle"
            :secondary-style="secondaryStyle"
            :active-role="activeRole"
            :sample-mode="sampleMode"
            @update:active-role="activeRole = $event"
            @update:sample-mode="sampleMode = $event"
          />
          <div class="hidden items-center justify-between text-xs text-bl2-muted lg:flex">
            <span>宽屏模式：画板随视口固定停留，实时反馈免滚动</span>
            <span>缩放基准：1280×720 参考播放器</span>
          </div>
        </div>
      </div>

      <!-- 控件容器：在同一包含块内紧随画板滚动 -->
      <div class="grid gap-4 pt-4 lg:pt-0">
        <!-- 角色切换器卡片：当前编辑的是哪一路一眼便知 -->
        <BlCard>
          <div class="flex flex-col gap-2">
            <span class="text-xs font-bold uppercase tracking-wider text-bl2-muted">当前编辑对象</span>
            <BlSegmented
              :model-value="activeRole"
              :options="roleOptions"
              class="w-full"
              @update:model-value="activeRole = ($event as SubtitleRole)"
            />
          </div>
        </BlCard>

        <!-- 控件表单卡片：所有连续调节滑杆轨道长度一致，数值区独立对齐 -->
        <BlCard :title="activeRole === 'primary' ? '第一字幕（原文）样式' : '第二字幕（译文）样式'">
          <!-- 位置 -->
          <BlSettingRow label="垂直中心位置" hint="按参考播放器高度百分比定位">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.centerY"
                  :min="50"
                  :max="95"
                  :step="0.5"
                  :format-value="(v) => `${v}%`"
                  @update:model-value="currentStyle.centerY = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 字号 -->
          <BlSettingRow label="字号" hint="基准参考字高">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.fontSize"
                  :min="16"
                  :max="48"
                  :step="1"
                  :format-value="(v) => `${v}px`"
                  @update:model-value="currentStyle.fontSize = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 字体与字重 -->
          <BlSettingRow label="字体族">
            <template #control>
              <BlSelect
                :model-value="currentStyle.fontFamily"
                :options="familyOptions"
                @update:model-value="currentStyle.fontFamily = ($event as FontFamilyKey)"
              />
            </template>
          </BlSettingRow>

          <BlSettingRow label="字重">
            <template #control>
              <BlSelect
                :model-value="String(currentStyle.fontWeight)"
                :options="weightOptions"
                @update:model-value="currentStyle.fontWeight = Number($event)"
              />
            </template>
          </BlSettingRow>

          <!-- 行高 -->
          <BlSettingRow label="行高">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.lineHeight"
                  :min="1.0"
                  :max="2.0"
                  :step="0.05"
                  :format-value="(v) => v.toFixed(2)"
                  @update:model-value="currentStyle.lineHeight = Number($event.toFixed(2))"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 最大宽度 -->
          <BlSettingRow label="最大宽度">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.maxWidth"
                  :min="50"
                  :max="100"
                  :step="1"
                  :format-value="(v) => `${v}%`"
                  @update:model-value="currentStyle.maxWidth = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 文字颜色与透明度 -->
          <BlSettingRow label="文字颜色">
            <template #control>
              <BlColorField
                :model-value="currentStyle.textColor"
                @update:model-value="currentStyle.textColor = $event"
              />
            </template>
          </BlSettingRow>

          <BlSettingRow label="文字透明度">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.textOpacity"
                  :min="0"
                  :max="100"
                  :step="1"
                  :format-value="(v) => `${v}%`"
                  @update:model-value="currentStyle.textOpacity = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 背景颜色与透明度 -->
          <BlSettingRow label="背景颜色">
            <template #control>
              <BlColorField
                :model-value="currentStyle.backgroundColor"
                @update:model-value="currentStyle.backgroundColor = $event"
              />
            </template>
          </BlSettingRow>

          <BlSettingRow label="背景透明度">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.backgroundOpacity"
                  :min="0"
                  :max="100"
                  :step="1"
                  :format-value="(v) => `${v}%`"
                  @update:model-value="currentStyle.backgroundOpacity = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <!-- 描边颜色与宽度 -->
          <BlSettingRow label="描边颜色">
            <template #control>
              <BlColorField
                :model-value="currentStyle.strokeColor"
                @update:model-value="currentStyle.strokeColor = $event"
              />
            </template>
          </BlSettingRow>

          <BlSettingRow label="描边宽度">
            <template #control>
              <div class="w-64 max-w-full">
                <BlSlider
                  :model-value="currentStyle.strokeWidth"
                  :min="0"
                  :max="6"
                  :step="0.5"
                  :format-value="(v) => `${v}px`"
                  @update:model-value="currentStyle.strokeWidth = $event"
                />
              </div>
            </template>
          </BlSettingRow>

          <div class="pt-3 border-t border-bl2-rule flex items-center justify-between">
            <span class="text-xs text-bl2-muted">修改实时保存在原型内存中</span>
            <BlButton variant="secondary" @click="resetCurrentRole">
              重置{{ activeRole === 'primary' ? '第一字幕' : '第二字幕' }}外观
            </BlButton>
          </div>
        </BlCard>
      </div>
    </div>
  </div>
</template>
