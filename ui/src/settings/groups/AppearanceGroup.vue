<script setup lang="ts">
import BlButton from "@/components/soft/BlButton.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDisclosure from "@/components/soft/BlDisclosure.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSlider from "@/components/soft/BlSlider.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import type { Role } from "../../../../extension/src/settingsTypes";
import GroupHeader from "../GroupHeader.vue";
import AppearanceStage from "../appearance/AppearanceStage.vue";
import AppearanceStyleCards from "../appearance/AppearanceStyleCards.vue";
import NumberField from "../appearance/NumberField.vue";
import { POSITION_RANGE, RANGES } from "../appearance/constants";
import { useTranslation } from "i18next-vue";
import { useSettingsContext } from "../context";
import {
  formatPercent as percent,
  formatPx as px,
  SLOT_ROLES,
  useAppearanceEditor,
} from "../appearance/useAppearanceEditor";

const {
  t,
  drawerAppearance,
  settings,
  playerEditing,
  role,
  resetConfirmOpen,
  resetTrigger,
  resetBusy,
  resetFailed,
  longText,
  draft,
  minGap,
  centerBounds,
  previewSettings,
  styleTitle,
  resetLabel,
  resetRoleTitle,
  roleOptions,
  roleTitle,
  slotReadout,
  positionValue,
  num,
  str,
  range,
  hex,
  controlLabel,
  setStyle,
  draftStyle,
  draftStageStyle,
  commitStyle,
  commitStageStyle,
  commitPosition,
  draftPosition,
  stepPosition,
  requestResetRole,
  resetRole,
  selectRole,
  togglePlayerEdit,
  familyOptions,
  roleSelectorLabel,
  orderHint,
  globalScopeNote,
  drawerGeometryTitle,
  drawerGeometryHint,
  editActiveHint,
  offlineTip,
  playerEditLabel,
  previewCaption,
  previewHint,
  stageHint,
  longTextLabel,
  longTextHint,
  numberHint,
  previewScaleNote,
  previewUnits,
  exactTitle,
  exactHint,
  groupType,
  groupDecor,
  exactSummary,
} = useAppearanceEditor({ ...useSettingsContext(), t: useTranslation().t });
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

      <AppearanceStyleCards
        :role="role"
        :style-title="styleTitle"
        :group-type="groupType"
        :group-decor="groupDecor"
        :reset-label="resetLabel"
        :family-options="familyOptions"
        :num="num"
        :str="str"
        :hex="hex"
        :range="range"
        :control-label="controlLabel"
        :role-title="roleTitle"
        :set-style="setStyle"
        :draft-style="draftStyle"
        :commit-style="commitStyle"
        :request-reset-role="requestResetRole"
      />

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

</style>
