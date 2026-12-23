import {
  centerFromPointer as sharedCenterFromPointer, clampCenter, constrainCenter, stepCenter,
} from "../../../../extension/src/appearanceEdit";
import { DEFAULT_SETTINGS } from "../../../../extension/src/settingsDefaults";
import { STYLE_SUFFIXES, type Role } from "../../../../extension/src/settingsTypes";
import type { SettingsPatch, SettingsState } from "../../lib/storage";
import { centerKey, styleKey } from "./constants";

export { clampCenter, constrainCenter, stepCenter };



export type PositionInputs = Pick<SettingsState, "primaryCenterY" | "secondaryCenterY">;

/** 指针 -> 中心百分比；画板沿用 stageTop / stageHeight 命名，换算由共享外观数学完成。 */
export function centerFromPointer(args: {
  clientY: number; stageTop: number; stageHeight: number; grabOffsetPx?: number;
}): number | null {
  return sharedCenterFromPointer({
    clientY: args.clientY,
    areaTop: args.stageTop,
    areaHeight: args.stageHeight,
    grabOffsetPx: args.grabOffsetPx,
  });
}

/** 位置编辑的单次提交：只写被编辑行，store.apply 原子写入 */
export function planPositionCommit(role: Role, y: number): SettingsPatch {
  return { [centerKey(role)]: clampCenter(y) };
}

/** 重置本行外观：STYLE_SUFFIXES（含 CenterY）全部回到默认值；另一行不动 */
export function planRoleReset(role: Role): SettingsPatch {
  const update: SettingsPatch = {};
  for (const suffix of STYLE_SUFFIXES) {
    const key = styleKey(role, suffix);
    Object.assign(update, { [key]: DEFAULT_SETTINGS[key] });
  }
  return update;
}
