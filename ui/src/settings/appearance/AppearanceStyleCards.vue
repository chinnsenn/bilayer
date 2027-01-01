<script setup lang="ts">
// [INPUT]: 依赖 AppearanceGroup 传入的样式读取、草稿/提交与重置回调。
// [OUTPUT]: 渲染外观设置的字体排版与背景描边两张卡片。
// [POS]: ui/src/settings/appearance 的展示子组件，隔离排印/装饰卡片与作用域样式。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlColorField from "@/components/soft/BlColorField.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import type { Role, StyleSuffix } from "../../../../extension/src/settingsTypes";
import NumberField from "./NumberField.vue";
import { RANGES, type RangedSuffix } from "./constants";
import { formatPercent, formatPx, formatRatio, WEIGHT_OPTIONS } from "./useAppearanceEditor";

defineProps<{
  role: Role;
  styleTitle: string;
  groupType: string;
  groupDecor: string;
  resetLabel: string;
  familyOptions: { value: string; label: string }[];
  num: (suffix: StyleSuffix) => number;
  str: (suffix: StyleSuffix) => string;
  hex: (suffix: StyleSuffix) => string;
  range: (suffix: RangedSuffix) => { min: number; max: number; step: number };
  controlLabel: (key: string) => string;
  roleTitle: (target: Role) => string;
  setStyle: (suffix: StyleSuffix, value: number | string) => void;
  draftStyle: (suffix: RangedSuffix, value: number) => void;
  commitStyle: (suffix: RangedSuffix, value: number) => void;
  requestResetRole: (event: MouseEvent) => void;
}>();

const { t } = useTranslation();
</script>

<template>
  <section class="section" aria-labelledby="appearance-type-title">
    <h2 id="appearance-type-title" class="section-label bl2-meta">{{ groupType }}</h2>
    <BlCard>
      <BlSettingRow :label='t("styleFontFamily")'>
        <template #control>
          <BlSelect
            :model-value="str('FontFamily')"
            :options="familyOptions"
            :aria-label='controlLabel("styleFontFamily")'
            @update:model-value="(value: string) => setStyle('FontFamily', value)"
          />
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleFontWeight")'>
        <template #control>
          <BlSelect
            :model-value="String(num('FontWeight'))"
            :options="WEIGHT_OPTIONS"
            :aria-label='controlLabel("styleFontWeight")'
            @update:model-value="(value: string) => setStyle('FontWeight', Number(value))"
          />
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleLineHeight")'>
        <template #control>
          <span class="control-cluster">
            <BlSlider
              :model-value="num('LineHeight')"
              v-bind="range('LineHeight')"
              :format-value="formatRatio"
              :hide-output="true"
              :aria-label='controlLabel("styleLineHeight")'
              @update:model-value="(value: number) => draftStyle('LineHeight', value)"
              @value-commit="(value: number) => commitStyle('LineHeight', value)"
            />
            <NumberField
              :model-value="num('LineHeight')"
              :range="RANGES.LineHeight"
              :label='controlLabel("styleLineHeight")'
              @commit="(value: number) => commitStyle('LineHeight', value)"
            />
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleTextColor")'>
        <template #control>
          <span class="style-color">
            <BlColorField
              :model-value="str('TextColor')"
              :aria-label='controlLabel("styleTextColor")'
              @update:model-value="(value: string) => setStyle('TextColor', value)"
            />
            <output class="style-value">{{ hex('TextColor') }}</output>
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleTextOpacity")'>
        <template #control>
          <span class="control-cluster">
            <BlSlider
              :model-value="num('TextOpacity')"
              v-bind="range('TextOpacity')"
              :format-value="formatPercent"
              :hide-output="true"
              :aria-label='controlLabel("styleTextOpacity")'
              @update:model-value="(value: number) => draftStyle('TextOpacity', value)"
              @value-commit="(value: number) => commitStyle('TextOpacity', value)"
            />
            <NumberField
              :model-value="num('TextOpacity')"
              :range="RANGES.TextOpacity"
              :label='controlLabel("styleTextOpacity")'
              suffix="%"
              @commit="(value: number) => commitStyle('TextOpacity', value)"
            />
          </span>
        </template>
      </BlSettingRow>
    </BlCard>
  </section>

  <section class="section" aria-labelledby="appearance-decor-title">
    <h2 id="appearance-decor-title" class="section-label bl2-meta">{{ groupDecor }}</h2>
    <BlCard>
      <BlSettingRow :label='t("styleStrokeWidth")'>
        <template #control>
          <span class="control-cluster">
            <BlSlider
              :model-value="num('StrokeWidth')"
              v-bind="range('StrokeWidth')"
              :format-value="formatPx"
              :hide-output="true"
              :aria-label='controlLabel("styleStrokeWidth")'
              @update:model-value="(value: number) => draftStyle('StrokeWidth', value)"
              @value-commit="(value: number) => commitStyle('StrokeWidth', value)"
            />
            <NumberField
              :model-value="num('StrokeWidth')"
              :range="RANGES.StrokeWidth"
              :label='controlLabel("styleStrokeWidth")'
              suffix="px"
              @commit="(value: number) => commitStyle('StrokeWidth', value)"
            />
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleStrokeColor")'>
        <template #control>
          <span class="style-color">
            <BlColorField
              :model-value="str('StrokeColor')"
              :aria-label='controlLabel("styleStrokeColor")'
              @update:model-value="(value: string) => setStyle('StrokeColor', value)"
            />
            <output class="style-value">{{ hex('StrokeColor') }}</output>
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleBackgroundColor")'>
        <template #control>
          <span class="style-color">
            <BlColorField
              :model-value="str('BackgroundColor')"
              :aria-label='controlLabel("styleBackgroundColor")'
              @update:model-value="(value: string) => setStyle('BackgroundColor', value)"
            />
            <output class="style-value">{{ hex('BackgroundColor') }}</output>
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow :label='t("styleBackgroundOpacity")'>
        <template #control>
          <span class="control-cluster">
            <BlSlider
              :model-value="num('BackgroundOpacity')"
              v-bind="range('BackgroundOpacity')"
              :format-value="formatPercent"
              :hide-output="true"
              :aria-label='controlLabel("styleBackgroundOpacity")'
              @update:model-value="(value: number) => draftStyle('BackgroundOpacity', value)"
              @value-commit="(value: number) => commitStyle('BackgroundOpacity', value)"
            />
            <NumberField
              :model-value="num('BackgroundOpacity')"
              :range="RANGES.BackgroundOpacity"
              :label='controlLabel("styleBackgroundOpacity")'
              suffix="%"
              @commit="(value: number) => commitStyle('BackgroundOpacity', value)"
            />
          </span>
        </template>
      </BlSettingRow>

      <BlSettingRow
        :label="resetLabel"
        :hint="t('appearanceResetConfirmDescription', { p1: styleTitle })"
      >
        <template #control>
          <BlButton size="sm" variant="secondary" @click="requestResetRole">
            {{ resetLabel }} · {{ roleTitle(role) }}
          </BlButton>
        </template>
      </BlSettingRow>
    </BlCard>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.section-label {
  margin: 0;
  color: var(--bl2-subtle);
  font: 500 11.5px / 1.3 var(--bl2-font-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.section-label:is(:lang(zh), :lang(ja)) {
  letter-spacing: 0;
  text-transform: none;
}

.control-cluster {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px 10px;
  max-width: 100%;
  min-width: 0;
}

@container (max-width: 400px) {
  .control-cluster {
    width: 100%;
    justify-content: flex-start;
  }

  .control-cluster :deep([data-bl2-part="slider-wrap"]) {
    flex: 1 1 160px;
    width: auto;
  }
}

.style-color {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.style-value {
  color: var(--bl2-muted);
  font-family: var(--bl2-font-mono);
  font-size: 12px;
}

/* DESIGN：下拉 168px；两个下拉共用同一右边缘（选择器在 BlSelect 内部，需要 deep） */
:deep([data-bl2-part="select"]) {
  min-width: 168px;
}
</style>
