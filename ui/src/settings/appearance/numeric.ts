import { clampToRange, decimalsOf, quantizeToStep, sizeFromCorner, widthFromEdge, type NumericRange } from "../../../../extension/src/appearanceEdit";
import { DEFAULT_SETTINGS } from "../../../../extension/src/settingsDefaults";
import type { Role } from "../../../../extension/src/settingsTypes";
import { centerKey, styleKey, type RangedSuffix } from "./constants";

export { clampToRange, decimalsOf, quantizeToStep, sizeFromCorner, widthFromEdge };
export type { NumericRange };

const UNIT_SUFFIX = /\s*(?:px|%)$/i;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * 数字输入框的提交解析：允许前后空白与 px / % 单位后缀。
 * 非法文本、空串与越界值一律返回 null，由控件回退到当前值，绝不夹取成另一个合法值。
 * 可选 precision 允许保留比步进更细的小数（例如位置拖动保留 0.1%，方向键仍按 1% 步进）。
 */
export function parseNumericInput(raw: string, range: NumericRange, precision?: number): number | null {
  const text = raw.trim().replace(UNIT_SUFFIX, "").trim();
  if (!DECIMAL.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < range.min || value > range.max) return null;
  const quantRange = precision !== undefined
    ? { min: range.min, max: range.max, step: Number((10 ** -precision).toFixed(precision)) }
    : range;
  return clampToRange(quantizeToStep(value, quantRange), range);
}

export function formatNumericInput(value: number, range: NumericRange, precision?: number): string {
  const decimals = Math.max(decimalsOf(range.step), decimalsOf(range.min), precision ?? 0);
  return String(Number(value.toFixed(decimals)));
}

/** 字段默认值单源：双击重置与「重置外观」读同一张 DEFAULT_SETTINGS */
export function defaultStyleValue(role: Role, suffix: RangedSuffix): number {
  return (DEFAULT_SETTINGS as unknown as Record<string, number>)[styleKey(role, suffix)]!;
}

export function defaultCenter(role: Role): number {
  return (DEFAULT_SETTINGS as unknown as Record<string, number>)[centerKey(role)]!;
}
