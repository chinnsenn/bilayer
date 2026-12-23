import type { Role } from "./settingsTypes";

export interface NumericRange {
  min: number;
  max: number;
  step: number;
}

export type AppearanceField = "CenterY" | "FontSize" | "MaxWidth";

/** 交互层位置夹边：不把字幕盒拖出画面；方向键 1%，Shift 5%。 */
export const POSITION_EDIT_RANGE = Object.freeze({ min: 5, max: 95, step: 1, shiftStep: 5 });

/** 播放器上可直接拖出的字段只有位置、字号与最大宽度。 */
export const EDIT_RANGES: Readonly<Record<AppearanceField, NumericRange>> = Object.freeze({
  CenterY: Object.freeze({ min: POSITION_EDIT_RANGE.min, max: POSITION_EDIT_RANGE.max, step: 0.1 }),
  FontSize: Object.freeze({ min: 18, max: 80, step: 1 }),
  MaxWidth: Object.freeze({ min: 55, max: 96, step: 1 }),
});

/** 未测到两行盒高时的兜底中心间隔；播放器与画板测量后按实际盒高传入。 */
export const POSITION_MIN_GAP = 8;

export interface AppearanceEditValue {
  role: Role;
  field: AppearanceField;
  value: number;
  /** 仅 CenterY 的有效：本次编辑使用的画面高度百分比最小中心距；不进入持久化。 */
  minGapPercent?: number;
}

export interface AppearanceEdit {
  role: Role;
  field: AppearanceField;
  value: number;
  /** storage.local 的扁平键：primaryCenterY / secondaryFontSize / … */
  key: `${Role}${AppearanceField}`;
}

export interface CenterInputs {
  primaryCenterY: number;
  secondaryCenterY: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function decimalsOf(value: number): number {
  const text = String(value);
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

export function clampToRange(value: number, range: NumericRange): number {
  return Math.min(range.max, Math.max(range.min, value));
}

/** 对齐到范围网格，避免浮点尾巴进入存储；调用方负责先夹取。 */
export function quantizeToStep(value: number, range: NumericRange): number {
  const steps = Math.round((value - range.min) / range.step);
  const decimals = Math.max(decimalsOf(range.step), decimalsOf(range.min));
  return Number((range.min + steps * range.step).toFixed(decimals));
}

/** 夹到交互范围并保留一位小数（与 CenterY 合同一致）。 */
export function clampCenter(value: number): number {
  return round1(Math.min(POSITION_EDIT_RANGE.max, Math.max(POSITION_EDIT_RANGE.min, value)));
}

/**
 * 两行不交叉：先夹到 5–95，再让上行 ≤ 下行 − minGap、下行 ≥ 上行 + minGap。
 * minGapPercent 缺省沿用 POSITION_MIN_GAP；播放器与画板用两行盒高换算后传入。
 * 另一行贴边时 5–95 优先，约束退化为单边；gap 限制在可用范围内，避免反向越界。
 */
export function constrainCenter(
  requested: number,
  role: Role,
  centers: CenterInputs,
  minGapPercent: number = POSITION_MIN_GAP,
): number {
  const value = clampCenter(requested);
  const other = role === "primary" ? centers.secondaryCenterY : centers.primaryCenterY;
  const gap = Number.isFinite(minGapPercent)
    ? Math.min(POSITION_EDIT_RANGE.max - POSITION_EDIT_RANGE.min, Math.max(0, minGapPercent))
    : POSITION_MIN_GAP;
  const bounded = role === "primary"
    ? Math.min(value, other - gap)
    : Math.max(value, other + gap);
  return clampCenter(bounded);
}

/** 方向键步进：direction -1 上移（数值减小）；Shift 为 5%，否则 1%。 */
export function stepCenter(current: number, direction: -1 | 1, shift: boolean): number {
  return clampCenter(current + direction * (shift ? POSITION_EDIT_RANGE.shiftStep : POSITION_EDIT_RANGE.step));
}

/** 指针 → 中心百分比；grabOffsetPx 是按下时指针相对盒中心的偏移，抓取瞬间不跳动。 */
export function centerFromPointer(args: {
  clientY: number;
  areaTop: number;
  areaHeight: number;
  grabOffsetPx?: number;
}): number | null {
  if (!(args.areaHeight > 0)) return null;
  return clampCenter(((args.clientY - args.areaTop - (args.grabOffsetPx ?? 0)) / args.areaHeight) * 100);
}

/**
 * 角手柄：字号按「指针到盒中心的距离 / 起始距离」的比例缩放。
 * 比值下限 0.05，指针穿过盒中心时不会瞬间塌到范围下限；结果对齐步长。
 */
export function sizeFromCorner(args: {
  startSize: number;
  startDistancePx: number;
  distancePx: number;
  range: NumericRange;
}): number {
  const { startSize, startDistancePx, distancePx, range } = args;
  const ratio = Math.max(0.05, Math.max(0, distancePx) / Math.max(startDistancePx, 1));
  return clampToRange(quantizeToStep(startSize * ratio, range), range);
}

/**
 * 边手柄：改 MaxWidth（百分比）。左右对称——单侧边缘移动 1px 会让居中盒总宽变化 2px；
 * deltaX 是屏幕像素位移，按参考帧宽度折成百分比；起始值不因抓取而跳变。
 */
export function widthFromEdge(args: {
  startWidth: number;
  deltaX: number;
  edge: "left" | "right";
  frameWidth: number;
  range: NumericRange;
}): number {
  const { startWidth, deltaX, edge, frameWidth, range } = args;
  if (!(frameWidth > 0)) return clampToRange(quantizeToStep(startWidth, range), range);
  const direction = edge === "right" ? 1 : -1;
  const percent = startWidth + (direction * deltaX * 200) / frameWidth;

  return clampToRange(quantizeToStep(percent, range), range);
}

export function appearanceEditKey(role: Role, field: AppearanceField): `${Role}${AppearanceField}` {
  return `${role}${field}`;
}

/** 设置抽屉 iframe → 宿主：只切换 content 本地调整模式，不承载任何持久化写入。 */
export const DRAWER_APPEARANCE_EDIT = "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT";
/** 宿主 → 设置抽屉 iframe：播放器上的选中行 / 模式事实，用于按钮与分段切换同步。 */
export const DRAWER_APPEARANCE_STATE = "BILAYER_SETTINGS_DRAWER_APPEARANCE_STATE";

export interface DrawerAppearanceAction {
  action: "enter" | "exit" | "role";
  role?: Role;
}

export interface DrawerAppearanceState {
  active: boolean;
  role: Role;
}

/**
 * 后台信任边界：只接受 primary|secondary × CenterY|FontSize|MaxWidth，
 * 数值必须落在交互范围内；CenterY 保留一位小数，字号与宽度必须是整数。
 */
export function normalizeAppearanceEdit(raw: unknown): AppearanceEdit | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { role, field, value } = raw as Record<string, unknown>;
  if (role !== "primary" && role !== "secondary") return null;
  if (field !== "CenterY" && field !== "FontSize" && field !== "MaxWidth") return null;
  if (!isFiniteNumber(value)) return null;
  const range = EDIT_RANGES[field];
  if (value < range.min || value > range.max) return null;
  if (field !== "CenterY" && !Number.isInteger(value)) return null;
  const normalized = field === "CenterY" ? round1(value) : value;
  return { role, field, value: normalized, key: appearanceEditKey(role, field) };
}
