<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlColorField from "@/components/soft/BlColorField.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import type { Role, StyleSuffix } from "../../../../extension/src/settingsTypes";
import type { SettingsState } from "../../lib/storage";
import GroupHeader from "../GroupHeader.vue";
import AppearanceStage from "../appearance/AppearanceStage.vue";
import NumberField from "../appearance/NumberField.vue";
import {
  FONT_FAMILIES, FONT_WEIGHTS, POSITION_MIN_GAP, POSITION_RANGE, RANGES, centerKey, styleKey,
  type RangedSuffix, type StageStyleSuffix,
} from "../appearance/constants";
import { defaultCenter, defaultStyleValue } from "../appearance/numeric";
import { constrainCenter, planPositionCommit, planRoleReset, stepCenter } from "../appearance/position";
import type { CenterBounds } from "../appearance/stageLayout";
import { useSettingsContext } from "../context";

const { t } = useTranslation();
const { store, drawerAppearance } = useSettingsContext();
const settings = computed(() => store.settings.value);
const playerEditing = computed(() => drawerAppearance?.active.value === true);

const role = ref<Role>("primary");
const resetConfirmOpen = ref(false);
const resetConfirmRole = ref<Role>("primary");
const resetTrigger = ref<HTMLElement>();
const resetBusy = ref(false);
const resetFailed = ref(false);
const longText = ref(false);
const draft = ref<number | null>(null);
/* 画板按实测盒高换算；未测量前沿用共享兜底间隔与边缘范围。所有位置输入共享同一约束。 */
const minGap = ref(POSITION_MIN_GAP);
const centerBounds = ref<Record<Role, CenterBounds>>({
  primary: { min: POSITION_RANGE.min, max: POSITION_RANGE.max },
  secondary: { min: POSITION_RANGE.min, max: POSITION_RANGE.max },
});
const styleDrafts = ref<Partial<Record<keyof SettingsState, { value: number; revision: number }>>>({});
const previewSettings = computed(() => ({
  ...settings.value!,
  ...Object.fromEntries(Object.entries(styleDrafts.value).map(([key, draft]) => [key, draft!.value])),
}));

/* 两个屏幕槽位独立命名，消除与“显示顺序（firstSubtitleOnTop）”的语义冲突 */
const ROW_TITLES: Record<Role, string> = {
  primary: "appearanceSubtitleFirst",
  secondary: "appearanceSubtitleSecond",
};
const SLOT_ROLES: readonly Role[] = ["primary", "secondary"];
const styleTitle = computed(() => t(ROW_TITLES[role.value]));
const resetLabel = computed(() => t("appearanceReset"));
const resetRoleTitle = computed(() => roleTitle(resetConfirmRole.value));
const roleOptions = computed(() => [
  { value: "primary", label: t("appearanceSubtitleFirst") },
  { value: "secondary", label: t("appearanceSubtitleSecond") },
]);
function roleTitle(target: Role): string {
  return t(ROW_TITLES[target]);
}
function slotReadout(target: Role): string {
  const pos = target === role.value && draft.value !== null ? draft.value : settings.value![centerKey(target)];
  const size = Number(previewSettings.value[styleKey(target, "FontSize")]);
  const width = Number(previewSettings.value[styleKey(target, "MaxWidth")]);
  return t("appearanceSlotGeometrySummary", {
    p1: String(pos),
    p2: String(size),
    p3: String(width),
  });
}
/* 当前行的位置：CenterY 是必填数字；拖动/滑块的临时值优先。模板由 v-if 保证 settings 已加载 */
const centerY = computed(() => settings.value![centerKey(role.value)]);
const positionValue = computed(() => draft.value ?? centerY.value);

const num = (suffix: StyleSuffix): number => Number(previewSettings.value[styleKey(role.value, suffix)]);
const str = (suffix: StyleSuffix): string => String(settings.value![styleKey(role.value, suffix)]);
const range = (suffix: RangedSuffix) => RANGES[suffix];
/* 每个控件的可访问名都带当前位置，避免同名字号 / 位置滑杆在读屏里无法区分 */
const controlLabel = (key: string): string => `${styleTitle.value} · ${t(key)}`;

/* 字体、字重与颜色保持即时写入。 */
function setStyle(suffix: StyleSuffix, value: number | string): void {
  void store.apply({ [styleKey(role.value, suffix)]: value });
}

/* 保存完成只能清理本次编辑的草稿，切行或后续提交使旧完成事件失效。 */
let editRevision = 0;
function draftStyle(suffix: RangedSuffix, value: number): void {
  styleDrafts.value[styleKey(role.value, suffix)] = { value, revision: ++editRevision };
}
/* 画板手柄（角字号 / 边宽度）：拖动期间只写草稿，取消时清掉草稿回到已保存值 */
function draftStageStyle(suffix: StageStyleSuffix, value: number | null): void {
  if (value === null) {
    delete styleDrafts.value[styleKey(role.value, suffix)];
    return;
  }
  draftStyle(suffix, value);
}
async function commitStyleFor(targetRole: Role, suffix: RangedSuffix, value: number): Promise<void> {
  const key = styleKey(targetRole, suffix);
  const revision = ++editRevision;
  styleDrafts.value[key] = { value, revision };
  await store.apply({ [key]: value });
  if (role.value === targetRole && styleDrafts.value[key]?.revision === revision) delete styleDrafts.value[key];
}
function commitStyle(suffix: RangedSuffix, value: number): void {
  void commitStyleFor(role.value, suffix, value);
}
function commitStageStyle(suffix: StageStyleSuffix, value: number, targetRole: Role): void {
  void commitStyleFor(targetRole, suffix, value);
}
/* 位置提交是两行不交叉且不贴边裁切的唯一落点：拖动、方向键、位置滑杆与数字输入都经这里夹一次 */
function constrainPosition(y: number, targetRole: Role): number {
  const bounds = centerBounds.value[targetRole];
  const bounded = Math.min(bounds.max, Math.max(bounds.min, y));
  return constrainCenter(bounded, targetRole, settings.value!, minGap.value);
}
async function commitPosition(y: number, targetRole: Role = role.value): Promise<void> {
  const revision = ++editRevision;
  const value = constrainPosition(y, targetRole);
  draft.value = value;
  await store.apply(planPositionCommit(targetRole, value));
  if (editRevision === revision && role.value === targetRole && draft.value === value) draft.value = null;
}
function draftPosition(value: number): void {
  draft.value = constrainPosition(value, role.value);
}
function stepPosition(direction: -1 | 1, shift: boolean, targetRole: Role = role.value): void {
  void commitPosition(stepCenter(positionValue.value, direction, shift), targetRole);
}
function requestResetRole(event: MouseEvent): void {
  resetConfirmRole.value = role.value;
  resetTrigger.value = event.currentTarget as HTMLElement;
  resetFailed.value = false;
  resetConfirmOpen.value = true;
}
async function resetRole(): Promise<void> {
  if (resetBusy.value) return;
  resetBusy.value = true;
  resetFailed.value = false;
  editRevision += 1;
  draft.value = null;
  styleDrafts.value = {};
  try {
    if (await store.apply(planRoleReset(resetConfirmRole.value))) resetConfirmOpen.value = false;
    else resetFailed.value = true;
  } finally {
    resetBusy.value = false;
  }
}
function applyRole(value: Role): void {
  editRevision += 1;
  role.value = value;
  draft.value = null;
  styleDrafts.value = {};
}
function selectRole(value: Role): void {
  if (role.value === value) return;
  applyRole(value);
  drawerAppearance?.setRole(value);
}
/* 播放器上点选另一行时，抽屉分段原地跟随；不重建 iframe、不写存储。 */
watch(() => drawerAppearance?.role.value, (value) => {
  if (value && value !== role.value) applyRole(value);
});

function togglePlayerEdit(): void {
  if (!drawerAppearance) return;
  if (drawerAppearance.active.value) drawerAppearance.exit();
  else drawerAppearance.enter(role.value);
}

const FAMILY_LABELS: Record<string, string> = {
  system: "styleFontSystem", sans: "styleFontSans",
  serif: "styleFontSerif", rounded: "styleFontRounded",
};
/* 字重选项就是数字，名字由行标签「字重 / Weight」承担 */
const familyOptions = computed(() => FONT_FAMILIES.map((value) => ({
  value, label: t(FAMILY_LABELS[value]),
})));
const weightOptions = FONT_WEIGHTS.map((value) => ({ value: String(value), label: String(value) }));

/* 输出格式：位置与透明度用 %，字号与描边用 px，行高两位小数，颜色是 #RRGGBB */
const percent = (value: number) => `${value}%`;
const px = (value: number) => `${value}px`;
const ratio = (value: number) => value.toFixed(2);
const hex = (suffix: StyleSuffix) => str(suffix).toUpperCase();

const roleSelectorLabel = computed(() => t("appearanceRoleSelector"));
const orderHint = computed(() => (settings.value?.firstSubtitleOnTop === false
  ? t("appearanceOrderBottomHint")
  : t("appearanceOrderTopHint")));
const globalScopeNote = computed(() => t("appearanceGlobalScopeNote"));
const drawerGeometryTitle = computed(() => t("appearanceDrawerGeometryTitle"));
const drawerGeometryHint = computed(() => t("appearanceDrawerGeometryHint"));
const editActiveHint = computed(() => t("appearanceEditActiveHint"));
const offlineTip = computed(() => t("appearanceOfflineTip"));
const playerEditLabel = computed(() => playerEditing.value
  ? t("appearanceEditFinish")
  : t("appearanceEditStart"));
const previewCaption = computed(() => t("appearancePreviewCaption"));
const previewHint = computed(() => t("appearancePreviewHint"));
const stageHint = computed(() => t("appearanceStageHint"));
const longTextLabel = computed(() => t("appearanceLongText"));
const longTextHint = computed(() => t("appearanceLongTextHint"));
const numberHint = computed(() => t("appearanceNumberHint"));
const previewScaleNote = computed(() => t("appearancePreviewScaleNote"));
const previewUnits = computed(() => t("appearancePreviewUnits"));
const exactTitle = computed(() => t("appearanceExactTitle"));
const exactHint = computed(() => (drawerAppearance
  ? t("appearanceExactHintDrawer")
  : t("appearanceExactHint")));
const groupType = computed(() => `${t("appearanceGroupType")} · ${styleTitle.value}`);
const groupDecor = computed(() => `${t("appearanceGroupDecor")} · ${styleTitle.value}`);
const exactSummary = computed(() => `${positionValue.value}% · ${num("FontSize")}px · ${num("MaxWidth")}%`);
</script>

<template>
  <section class="appearance-group grid gap-6" aria-labelledby="group-appearance-title">
    <GroupHeader
      id="group-appearance-title"
      :title='t("groupAppearanceTitle")'
      :lead='t("appearanceIntro")'
    />

    <div v-if="settings" class="grid gap-6">
      <BlCard v-if="drawerAppearance" class="drawer-geometry-card">
        <div class="drawer-geometry-copy">
          <h2 class="drawer-geometry-title">{{ drawerGeometryTitle }}</h2>
          <p class="drawer-geometry-hint">{{ drawerGeometryHint }}</p>
          <p class="drawer-geometry-note">{{ orderHint }} · {{ globalScopeNote }}</p>
        </div>
        <div class="slot-readout-grid">
          <button
            v-for="lineRole in SLOT_ROLES"
            :key="lineRole"
            type="button"
            class="slot-readout-item"
            :data-role="lineRole"
            :data-active="lineRole === role ? 'true' : undefined"
            :aria-pressed="lineRole === role"
            @click="selectRole(lineRole)"
          >
            <span class="slot-readout-name">{{ roleTitle(lineRole) }}</span>
            <span class="slot-readout-val">{{ slotReadout(lineRole) }}</span>
          </button>
        </div>
        <div class="drawer-geometry-actions">
          <BlButton
            size="sm"
            :variant="playerEditing ? 'secondary' : 'primary'"
            :aria-pressed="playerEditing"
            @click="togglePlayerEdit"
          >
            {{ playerEditLabel }}
          </BlButton>
        </div>
        <p v-if="playerEditing" role="status" class="drawer-edit-active">{{ editActiveHint }}</p>
      </BlCard>

      <BlCard v-else class="appearance-preview-card">
        <figure class="appearance-preview">
          <section class="preview-toolbar" aria-labelledby="appearance-role-label">
            <h2 id="appearance-role-label" class="bl2-sr-only">{{ roleSelectorLabel }}</h2>
            <BlSegmented
              :model-value="role"
              :options="roleOptions"
              :aria-label="roleSelectorLabel"
              @update:model-value="(value: string) => selectRole(value as Role)"
            />
            <div class="preview-toolbar-meta">
              <span class="form-head-meta bl2-meta preview-readout" :title="previewCaption">
                1280×720 · {{ slotReadout(role) }}
              </span>
              <div class="preview-long-toggle" :title="longTextHint">
                <span class="preview-long-label">{{ longTextLabel }}</span>
                <BlSwitch
                  :model-value="longText"
                  :aria-label="longTextLabel"
                  @update:model-value="(value: boolean) => longText = value"
                />
              </div>
            </div>
          </section>
          <AppearanceStage
            :settings="previewSettings"
            :role="role"
            :long-text="longText"
            :draft="draft"
            @update:draft="draft = $event"
            @select="selectRole"
            @commit="commitPosition"
            @step="stepPosition"
            @update:style="draftStageStyle"
            @style-commit="commitStageStyle"
            @min-gap="minGap = $event"
            @center-bounds="centerBounds = $event"
          />
          <figcaption class="preview-footer">
            <p class="role-context-meta">{{ orderHint }} · {{ globalScopeNote }}</p>
            <div class="preview-footer-end">
              <span class="preview-hint">{{ previewCaption }} · {{ previewHint }}</span>
              <details class="preview-help">
                <summary class="preview-help-toggle">
                  <span class="preview-help-icon" aria-hidden="true">?</span>
                  <span>{{ t('appearancePreviewHelpToggle') }}</span>
                </summary>
                <div class="preview-guidance">
                  <p class="preview-guidance-item">
                    <span class="preview-guidance-label">{{ t('appearancePreviewControlsLabel') }}</span>
                    <span>{{ stageHint }}</span>
                  </p>
                  <p class="preview-guidance-item">
                    <span class="preview-guidance-label">{{ t('appearancePreviewUnitsLabel') }}</span>
                    <span>{{ previewUnits }} {{ previewScaleNote }}</span>
                  </p>
                  <p class="preview-guidance-item">
                    <span class="preview-guidance-label">{{ t('appearancePreviewOfflineLabel') }}</span>
                    <span>{{ offlineTip }}</span>
                  </p>
                </div>
              </details>
            </div>
          </figcaption>
        </figure>
      </BlCard>

      <div v-if="drawerAppearance" class="appearance-measurement" aria-hidden="true" :inert="true">
        <AppearanceStage
          :settings="previewSettings"
          :role="role"
          :long-text="longText"
          :draft="draft"
          @min-gap="minGap = $event"
          @center-bounds="centerBounds = $event"
        />
      </div>

      <BlCard class="exact-card">
        <BlDisclosure :label="exactTitle" :hint="exactHint">
          <template #summary>
            <span class="exact-summary">{{ exactSummary }}</span>
          </template>
          <div class="exact-body">
            <p class="exact-hint">{{ numberHint }}</p>
            <BlSettingRow :label='t("appearancePosition")'>
              <template #control>
                <span class="control-cluster">
                  <BlSlider
                    :model-value="positionValue"
                    :min="POSITION_RANGE.min"
                    :max="POSITION_RANGE.max"
                    :step="POSITION_RANGE.step"
                    :format-value="percent"
                    :hide-output="true"
                    :aria-label='controlLabel("appearancePosition")'
                    @update:model-value="draftPosition"
                    @value-commit="commitPosition"
                  />
                  <NumberField
                    :model-value="positionValue"
                    :range="POSITION_RANGE"
                    :precision="1"
                    :label='controlLabel("appearancePosition")'
                    suffix="%"
                    @commit="(value: number) => commitPosition(value)"
                  />
                </span>
              </template>
            </BlSettingRow>

            <BlSettingRow :label='t("styleFontSize")'>
              <template #control>
                <span class="control-cluster">
                  <BlSlider
                    :model-value="num('FontSize')"
                    v-bind="range('FontSize')"
                    :format-value="px"
                    :hide-output="true"
                    :aria-label='controlLabel("styleFontSize")'
                    @update:model-value="(value: number) => draftStyle('FontSize', value)"
                    @value-commit="(value: number) => commitStyle('FontSize', value)"
                  />
                  <NumberField
                    :model-value="num('FontSize')"
                    :range="RANGES.FontSize"
                    :label='controlLabel("styleFontSize")'
                    suffix="px"
                    @commit="(value: number) => commitStyle('FontSize', value)"
                  />
                </span>
              </template>
            </BlSettingRow>

            <BlSettingRow :label='t("styleMaxWidth")'>
              <template #control>
                <span class="control-cluster">
                  <BlSlider
                    :model-value="num('MaxWidth')"
                    v-bind="range('MaxWidth')"
                    :format-value="percent"
                    :hide-output="true"
                    :aria-label='controlLabel("styleMaxWidth")'
                    @update:model-value="(value: number) => draftStyle('MaxWidth', value)"
                    @value-commit="(value: number) => commitStyle('MaxWidth', value)"
                  />
                  <NumberField
                    :model-value="num('MaxWidth')"
                    :range="RANGES.MaxWidth"
                    :label='controlLabel("styleMaxWidth")'
                    suffix="%"
                    @commit="(value: number) => commitStyle('MaxWidth', value)"
                  />
                </span>
              </template>
            </BlSettingRow>
          </div>
        </BlDisclosure>
      </BlCard>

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
                :options="weightOptions"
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
                  :format-value="ratio"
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
                  :format-value="percent"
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
                  :format-value="px"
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
                  :format-value="percent"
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

      <BlConfirmDialog
        v-model:open="resetConfirmOpen"
        :title="t('appearanceResetConfirmTitle', { p1: resetRoleTitle })"
        :description="t('appearanceResetConfirmDescription', { p1: resetRoleTitle })"
        :confirm-label="t(resetFailed ? 'settingsRetry' : 'appearanceResetConfirmAction')"
        :cancel-label="t('commonCancel')"
        :busy="resetBusy"
        :error="resetFailed ? t('appearanceResetSaveFailed') : undefined"
        :trigger="resetTrigger"
        @confirm="resetRole"
      />
    </div>
  </section>
</template>

<style scoped>
/* 消除 GroupHeader 24px 下距与 grid gap-6 叠加产生的 48px 双倍空距 */
.appearance-group > :deep(.group-head) {
  margin-bottom: 0;
}

/* ---- 外部 mono 分区标签 + 卡片组 ---- */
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

.form-head-meta {
  color: var(--bl2-action-fg);
  font: 500 11.5px / 1.3 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}

/* ---- 抽屉真视频联动控制卡（紧凑 16px / 12px 节奏） ---- */
.drawer-geometry-card :deep(.bl2-card-body) {
  padding: 16px;
  gap: 12px;
}

.drawer-geometry-copy {
  display: grid;
  gap: 3px;
}

.drawer-geometry-title {
  margin: 0;
  color: var(--bl2-fg);
  font-size: 14px;
  font-weight: 700;
  line-height: 1.4;
}

.drawer-geometry-hint {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
}

.drawer-geometry-note {
  margin: 0;
  color: var(--bl2-subtle);
  font-size: 12px;
  line-height: 1.45;
}

.appearance-measurement {
  position: fixed;
  top: 0;
  left: -9999px;
  z-index: -1;
  width: 1280px;
  height: 720px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  contain: layout paint;
}

.slot-readout-grid {
  display: grid;
  gap: 8px;
}

.slot-readout-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 8px;
  padding: 8px 12px;
  border: 1px solid var(--bl2-rule-2);
  border-radius: var(--bl2-ref-radius-md);
  background-color: var(--bl2-inset);
  background-image: var(--bl2-well-grad);
  box-shadow: var(--bl2-well-shadow);
  color: var(--bl2-fg);
  text-align: start;
  cursor: pointer;
  transition: border-color var(--bl2-duration) var(--bl2-ease), background-color var(--bl2-duration) var(--bl2-ease), box-shadow var(--bl2-duration) var(--bl2-ease);
}

.slot-readout-item:hover {
  border-color: var(--bl2-control-border);
}

.slot-readout-item:focus-visible {
  outline: 2px solid var(--bl2-focus);
  outline-offset: 2px;
}

.slot-readout-item[data-active="true"] {
  border-color: var(--bl2-focus);
  background-color: color-mix(in srgb, var(--bl2-ref-coral) 8%, var(--bl2-surface));
  background-image: none;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--bl2-focus) 24%, transparent);
}

.slot-readout-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--bl2-fg);
}

.slot-readout-val {
  color: var(--bl2-muted);
  font: 500 11.5px / 1.4 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}

.drawer-geometry-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.drawer-edit-active {
  margin: 0;
  padding: 8px 12px;
  border-left: 3px solid var(--bl2-focus);
  border-radius: var(--bl2-ref-radius-sm);
  background-color: color-mix(in srgb, var(--bl2-ref-coral) 10%, var(--bl2-surface));
  color: var(--bl2-fg);
  font-size: 12.5px;
  line-height: 1.45;
}

/* ---- 离线预览卡：顶栏分段 + 1280×720 读数 + 长句开关，下方紧凑说明 ---- */
.appearance-preview-card :deep(.bl2-card-body) {
  padding: 16px;
  gap: 12px;
}

.appearance-preview {
  display: grid;
  gap: 12px;
  min-width: 0;
  margin: 0;
}

.preview-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.preview-toolbar-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px 12px;
  min-width: 0;
  margin-inline-start: auto;
}

.preview-readout {
  white-space: nowrap;
}

.preview-long-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--bl2-rule);
}

.preview-long-label {
  color: var(--bl2-muted);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.preview-footer {
  display: grid;
  gap: 6px;
  color: var(--bl2-muted);
}

.preview-footer-end {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
}

.role-context-meta {
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
}

.preview-hint {
  color: var(--bl2-subtle);
  font: 500 11px / 1.35 var(--bl2-font-mono);
}

.preview-help {
  width: 100%;
}

.preview-help-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 6px 8px 6px 0;
  color: var(--bl2-action-fg);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.3;
  list-style: none;
  cursor: pointer;
}

.preview-help-toggle::-webkit-details-marker {
  display: none;
}

.preview-help-toggle:focus-visible {
  outline: 2px solid var(--bl2-focus);
  outline-offset: 2px;
  border-radius: 6px;
}

.preview-help-icon {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1px solid currentColor;
  border-radius: var(--bl2-ref-radius-full);
  font: 700 11px / 1 var(--bl2-font-mono);
}

.preview-guidance {
  display: grid;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--bl2-rule);
}

@media (min-width: 900px) and (min-height: 820px) {
  .appearance-preview-card {
    position: sticky;
    top: 16px;
    z-index: 4;
  }
}

.preview-guidance-item {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 4px 10px;
  margin: 0;
  color: var(--bl2-muted);
  font-size: 12px;
  line-height: 1.45;
}

.preview-guidance-label {
  color: var(--bl2-fg-2);
  font-size: 11px;
  font-weight: 700;
}

/* ---- 精确调整卡片化折叠 ---- */
.exact-summary {
  color: var(--bl2-muted);
  font: 500 11.5px / 1.3 var(--bl2-font-mono);
  font-variant-numeric: tabular-nums;
}

.exact-body {
  display: grid;
  gap: 0;
}

.exact-hint {
  margin: 0 0 4px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--bl2-rule);
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: 1.45;
}

/* 滑杆与精确输入并排；窄容器内滑杆弹性收窄并与数字框左对齐 */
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
