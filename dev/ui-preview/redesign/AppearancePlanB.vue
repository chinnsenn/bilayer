<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlColorField from "@/components/soft/BlColorField.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import BlTabs from "@/components/soft/BlTabs.vue";
import AppearanceCanvas from "./AppearanceCanvas.vue";
import type { FontFamilyKey, SampleMode, SubtitleRole, SubtitleStyle } from "./types";
import { AUDIT_NOTES, DEFAULT_PRIMARY_STYLE, DEFAULT_SECONDARY_STYLE } from "./types";

const activeRole = ref<SubtitleRole>("primary");
const sampleMode = ref<SampleMode>("regular");
const activeTab = ref<string>("typography");

const primaryStyle = reactive<SubtitleStyle>({ ...DEFAULT_PRIMARY_STYLE });
const secondaryStyle = reactive<SubtitleStyle>({ ...DEFAULT_SECONDARY_STYLE });

const currentStyle = computed(() => (activeRole.value === "primary" ? primaryStyle : secondaryStyle));

const roleOptions = [
  { value: "primary", label: "第一字幕（原文）" },
  { value: "secondary", label: "第二字幕（译文）" },
];

const tabItems = [
  { value: "typography", label: "文字属性" },
  { value: "background", label: "背景与描边" },
  { value: "position", label: "位置与版式" },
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

function stepPosition(delta: number): void {
  const next = Math.min(95, Math.max(50, Number((currentStyle.value.centerY + delta).toFixed(1))));
  currentStyle.value.centerY = next;
}

function resetPosition(): void {
  const defaults = activeRole.value === "primary" ? DEFAULT_PRIMARY_STYLE : DEFAULT_SECONDARY_STYLE;
  currentStyle.value.centerY = defaults.centerY;
}

function resetCurrentRole(): void {
  const defaults = activeRole.value === "primary" ? DEFAULT_PRIMARY_STYLE : DEFAULT_SECONDARY_STYLE;
  Object.assign(currentStyle.value, defaults);
}

const audit = AUDIT_NOTES.appearanceB;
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

    <!-- 主工作区：画板与控件共同的包含块，确保画板在控件向下滚动时吸顶停留 -->
    <div class="mx-auto w-full max-w-3xl">
      <!-- 顶部吸顶画板容器 -->
      <div
        class="sticky top-0 z-20 rounded-b-bl2-lg border-b border-bl2-rule bg-bl2-surface/95 p-3 shadow-md backdrop-blur-md"
      >
        <AppearanceCanvas
          :primary-style="primaryStyle"
          :secondary-style="secondaryStyle"
          :active-role="activeRole"
          :sample-mode="sampleMode"
          @update:active-role="activeRole = $event"
          @update:sample-mode="sampleMode = $event"
        />
      </div>

      <!-- 下方工作区：居中单列，标签页分步 -->
      <div class="grid gap-4 pt-4">
        <!-- 角色选择栏：一眼区分第一与第二字幕 -->
        <BlCard>
          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold uppercase tracking-wider text-bl2-muted">编辑目标</span>
              <span class="text-xs text-bl2-muted font-mono">
                当前调整：{{ activeRole === 'primary' ? '第一字幕（原文）' : '第二字幕（译文）' }}
              </span>
            </div>
            <BlSegmented
              :model-value="activeRole"
              :options="roleOptions"
              class="w-full"
              @update:model-value="activeRole = ($event as SubtitleRole)"
            />
          </div>
        </BlCard>

        <!-- 属性标签页分组：文字 / 背景 / 位置 -->
        <BlCard>
          <BlTabs
            :items="tabItems"
            :model-value="activeTab"
            class="w-full"
            @update:model-value="activeTab = $event"
          >
            <!-- 标签 1：文字属性 -->
            <template #typography>
              <div class="grid gap-2 pt-2">
                <BlSettingRow label="字号" hint="基准参考播放器字号">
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
              </div>
            </template>

            <!-- 标签 2：背景与描边 -->
            <template #background>
              <div class="grid gap-2 pt-2">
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
              </div>
            </template>

            <!-- 标签 3：位置与版式 -->
            <template #position>
              <div class="grid gap-2 pt-2">
                <BlSettingRow label="垂直中心位置" hint="按 16:9 画板高度百分比定位">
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

                <!-- 快捷微调按钮组与重置位置 -->
                <div class="flex items-center justify-end gap-2 pb-2">
                  <BlButton variant="secondary" size="sm" @click="stepPosition(-1)">上移 1%</BlButton>
                  <BlButton variant="secondary" size="sm" @click="stepPosition(1)">下移 1%</BlButton>
                  <BlButton variant="secondary" size="sm" @click="stepPosition(-5)">上移 5%</BlButton>
                  <BlButton variant="secondary" size="sm" @click="stepPosition(5)">下移 5%</BlButton>
                  <BlButton variant="secondary" size="sm" @click="resetPosition">恢复默认位置</BlButton>
                </div>

                <BlSettingRow label="行高" hint="多行折行垂直间距倍率">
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

                <BlSettingRow label="最大宽度" hint="单行字幕占屏幕的最大宽度比例">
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
              </div>
            </template>
          </BlTabs>

          <div class="mt-4 pt-3 border-t border-bl2-rule flex items-center justify-between">
            <span class="text-xs text-bl2-muted">标签页组织使得表单较为紧凑，降低滚动距离</span>
            <BlButton variant="secondary" @click="resetCurrentRole">
              重置{{ activeRole === 'primary' ? '第一字幕' : '第二字幕' }}外观
            </BlButton>
          </div>
        </BlCard>
      </div>
    </div>
  </div>
</template>
