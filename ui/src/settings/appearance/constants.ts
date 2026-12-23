import { EDIT_RANGES, POSITION_EDIT_RANGE, POSITION_MIN_GAP } from "../../../../extension/src/appearanceEdit";
import type { Role, StyleSuffix } from "../../../../extension/src/settingsTypes";
import type { SettingsState } from "../../lib/storage";

export const ROLES: readonly Role[] = ["primary", "secondary"];

export type RangedSuffix =
  | "FontSize" | "LineHeight" | "MaxWidth" | "TextOpacity" | "StrokeWidth" | "BackgroundOpacity";

/* 原页面 的 #styleFontSize 等控件的 min/max/step；字号与最大宽度直接取共享外观数学的交互范围 */
export const RANGES: Readonly<Record<RangedSuffix, { min: number; max: number; step: number }>> = {
  FontSize: EDIT_RANGES.FontSize,
  LineHeight: { min: 1, max: 1.6, step: 0.05 },
  MaxWidth: EDIT_RANGES.MaxWidth,
  TextOpacity: { min: 40, max: 100, step: 5 },
  StrokeWidth: { min: 0, max: 4, step: 0.5 },
  BackgroundOpacity: { min: 0, max: 90, step: 5 },
};

/* 位置范围与未测盒高时的兜底间隔由共享外观数学单源给出；实测间距由画板传入 */
export const POSITION_RANGE = POSITION_EDIT_RANGE;
export { POSITION_MIN_GAP };

/* 画板可拖出的样式字段：角手柄改字号、左右边缘手柄改最大宽度 */
export type StageStyleSuffix = "FontSize" | "MaxWidth";

export const FONT_FAMILIES = ["system", "sans", "serif", "rounded"] as const;
export const FONT_WEIGHTS = [500, 600, 700, 800] as const;


export const centerKey = (role: Role) => `${role}CenterY` as "primaryCenterY" | "secondaryCenterY";
export const styleKey = (role: Role, suffix: StyleSuffix) => `${role}${suffix}` as keyof SettingsState;
