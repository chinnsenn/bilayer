// [INPUT]: 依赖 Vue 响应式 API、i18next-vue、appearance 常量/位置计算与 settings context。
// [OUTPUT]: 导出 useAppearanceEditor 与 AppearanceEditorReturn。
// [POS]: ui/src/settings/appearance 的编辑状态与持久化 composable，承接 AppearanceGroup 与 AppearanceStyleCards 共享状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, ref, watch } from "vue";
import type { Role, StyleSuffix } from "../../../../extension/src/settingsTypes";
import type { SettingsState } from "../../lib/storage";
import {
  FONT_FAMILIES, FONT_WEIGHTS, POSITION_MIN_GAP, POSITION_RANGE, RANGES, centerKey, styleKey,
  type RangedSuffix, type StageStyleSuffix,
} from "./constants";
import { constrainCenter, planPositionCommit, planRoleReset, stepCenter } from "./position";
import type { CenterBounds } from "./stageLayout";
import type { SettingsContext } from "../context";

export type AppearanceEditorContext = Pick<SettingsContext, "store" | "drawerAppearance"> & {
  t: (key: string, options?: Record<string, unknown>) => string;
};

/* 两个屏幕槽位独立命名，消除与“显示顺序（firstSubtitleOnTop）”的语义冲突 */
const ROW_TITLES: Record<Role, string> = {
  primary: "appearanceSubtitleFirst",
  secondary: "appearanceSubtitleSecond",
};

const FAMILY_LABELS: Record<string, string> = {
  system: "styleFontSystem",
  sans: "styleFontSans",
  serif: "styleFontSerif",
  rounded: "styleFontRounded",
};

export const SLOT_ROLES: readonly Role[] = ["primary", "secondary"];
export const WEIGHT_OPTIONS = FONT_WEIGHTS.map((value) => ({ value: String(value), label: String(value) }));

export const formatPercent = (value: number) => `${value}%`;
export const formatPx = (value: number) => `${value}px`;
export const formatRatio = (value: number) => value.toFixed(2);

export function useAppearanceEditor(context: AppearanceEditorContext) {
  const { store, drawerAppearance, t } = context;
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
    ...Object.fromEntries(Object.entries(styleDrafts.value).map(([key, item]) => [key, item!.value])),
  }));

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
  const hex = (suffix: StyleSuffix) => str(suffix).toUpperCase();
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

  /* 字重选项就是数字，名字由行标签「字重 / Weight」承担 */
  const familyOptions = computed(() => FONT_FAMILIES.map((value) => ({
    value,
    label: t(FAMILY_LABELS[value]),
  })));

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

  return {
    t,
    drawerAppearance,
    settings,
    playerEditing,
    role,
    resetConfirmOpen,
    resetConfirmRole,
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
  };
}
