// [INPUT]: 依赖 appearanceEdit、settingsDefaults、overlayTemplate 与 overlayTypes。
// [OUTPUT]: 导出 EditGrip、keyboardEditValue、formatEditReadout、gripDirection、readSetting 与 syncEditGripAria。
// [POS]: content/overlayEdit.ts 的纯编辑步长计算与 ARIA slider 语义同步子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  EDIT_RANGES,
  POSITION_EDIT_RANGE,
  appearanceEditKey,
  clampToRange,
  quantizeToStep,
  stepCenter,
  type AppearanceField,
} from "../appearanceEdit";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import type { RuntimeSettings } from "./types";
import { isLineElement, type SubtitleLine } from "./overlayTemplate";
import type { SubtitleEditMode, SubtitleRole } from "./overlayTypes";

export type EditGrip = "size-top" | "size-bottom" | "width-left" | "width-right";

/** 键盘编辑步长：字号 / 宽度用范围步长，粗粒度复用位置编辑既有的 Shift 5 常量。 */
export function keyboardEditValue(field: AppearanceField, current: number, direction: -1 | 1, shift: boolean): number {
  if (field === "CenterY") return stepCenter(current, direction, shift);
  const range = EDIT_RANGES[field];
  const delta = direction * range.step * (shift ? POSITION_EDIT_RANGE.shiftStep : 1);
  return clampToRange(quantizeToStep(current + delta, range), range);
}

/** 读数带、slider aria-valuetext 与拖动提示共用同一模板替换。 */
export function formatEditReadout(template: string | undefined, value: number): string {
  return (template ?? "{{p1}}").replace(/\{\{\s*p1\s*\}\}/g, String(value));
}

export function gripDirection(kind: EditGrip, key: string): -1 | 1 | 0 {
  if (key === "ArrowRight") return kind === "width-right" ? 1 : -1;
  if (key === "ArrowLeft") return kind === "width-right" ? -1 : 1;
  return 0;
}

export function readSetting(settings: RuntimeSettings | null, role: SubtitleRole, field: AppearanceField): number {
  const key = appearanceEditKey(role, field);
  return settings ? Number(settings[key]) || DEFAULT_SETTINGS[key] : DEFAULT_SETTINGS[key];
}

export interface SyncEditGripAriaInput {
  editMode: SubtitleEditMode | null;
  editRole: SubtitleRole;
  settings: RuntimeSettings | null;
  grips: Record<EditGrip, HTMLElement>;
  containers: Record<SubtitleRole, HTMLElement>;
}

/** 读数带与 slider 语义共用同一模板，仅暴露当前启用的宽度手柄与选中行。 */
export function syncEditGripAria({
  editMode,
  editRole,
  settings,
  grips,
  containers,
}: SyncEditGripAriaInput): void {
  for (const [kind, grip] of Object.entries(grips) as [EditGrip, HTMLElement][]) {
    if (typeof grip.setAttribute !== "function") continue;
    if (!editMode || (kind !== "width-left" && kind !== "width-right")) {
      grip.setAttribute("tabindex", "-1");
      grip.removeAttribute("role");
      grip.removeAttribute("aria-label");
      grip.removeAttribute("aria-orientation");
      grip.removeAttribute("aria-valuemin");
      grip.removeAttribute("aria-valuemax");
      grip.removeAttribute("aria-valuenow");
      grip.removeAttribute("aria-valuetext");
      continue;
    }
    const range = EDIT_RANGES.MaxWidth;
    const value = readSetting(settings, editRole, "MaxWidth");
    grip.setAttribute("aria-label", editMode.labels.width);
    grip.setAttribute("role", "slider");
    grip.setAttribute("tabindex", "0");
    grip.setAttribute("aria-orientation", "horizontal");
    grip.setAttribute("aria-valuemin", String(range.min));
    grip.setAttribute("aria-valuemax", String(range.max));
    grip.setAttribute("aria-valuenow", String(value));
    grip.setAttribute("aria-valuetext", formatEditReadout(editMode.labels.widthReadout, value));
  }
  for (const role of ["primary", "secondary"] as const) {
    const container = containers[role];
    for (let index = 0; index < container.children.length; index++) {
      const line = container.children[index] as SubtitleLine | undefined;
      if (!line || !isLineElement(line)) continue;
      if (editMode && role === editRole && typeof line.setAttribute === "function") {
        const value = readSetting(settings, role, "CenterY");
        line.setAttribute("role", "slider");
        line.setAttribute("aria-label", editMode.labels.move);
        line.setAttribute("aria-valuemin", String(EDIT_RANGES.CenterY.min));
        line.setAttribute("aria-valuemax", String(EDIT_RANGES.CenterY.max));
        line.setAttribute("aria-valuenow", String(value));
        line.setAttribute("aria-valuetext", formatEditReadout(editMode.labels.positionReadout, value));
        line.setAttribute("aria-keyshortcuts", "Tab");
      } else if (typeof line.removeAttribute === "function") {
        line.removeAttribute("aria-valuemin");
        line.removeAttribute("aria-valuemax");
        line.removeAttribute("aria-valuenow");
        line.removeAttribute("aria-valuetext");
        line.removeAttribute("aria-keyshortcuts");
      }
    }
  }
}
