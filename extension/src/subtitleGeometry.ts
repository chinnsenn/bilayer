import { rectFromCenter } from "./subtitlePosition";
import type { Role } from "./settingsTypes";

export interface SubtitleFrame { width: number; height: number }
export interface SubtitleCenters { primary: number; secondary: number }
export interface PlayerAppearance {
  primaryFontSize: unknown;
  secondaryFontSize: unknown;
  primaryStrokeWidth: unknown;
  secondaryStrokeWidth: unknown;
}
export interface SubtitleBox {
  role: Role;
  top: number;
  height: number;
  clipped: boolean;
}
export const SUBTITLE_LINE_GAP = 4;
export const SUBTITLE_FONT_FAMILIES: Readonly<Record<string, string>> = {
  system: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
  sans: '"Avenir Next", Avenir, "Helvetica Neue", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  rounded: '"Arial Rounded MT Bold", "SF Pro Rounded", -apple-system, sans-serif',
};
const ROLES: readonly Role[] = ["primary", "secondary"];

export function colorWithOpacity(color: unknown, opacity: unknown): string {
  const normalized = String(color ?? "#000000").replace(/^#/, "");
  const hex = normalized.length === 3
    ? normalized.split("").map((value) => value + value).join("")
    : normalized.padEnd(6, "0").slice(0, 6);
  const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const alpha = Math.max(0, Math.min(100, Number(opacity ?? 100))) / 100;
  return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`;
}

// 小播放器（scale < 1）字号按画面高度封顶：原型 360×270 的第二行是 28px（28 / 270 ≈ 10.4%），
// 取 10.5% 作为上限，让默认 24/28 在小播放器仍是 24/28，同时压住过大的自定义字号；
// 标准与大播放器（scale >= 1）直接使用设置值（最大 80px）。12px 是硬下限。
export const PLAYER_FONT_CAP_RATIO = 0.105;
export const PLAYER_FONT_MIN_PX = 12;
export function playerAppearance(frame: SubtitleFrame, appearance: PlayerAppearance) {
  const scale = Math.max(0.42, Math.min(1, Number(frame.width) / 640, Number(frame.height) / 360));
  const cap = Math.max(PLAYER_FONT_MIN_PX, Math.round(Number(frame.height) * PLAYER_FONT_CAP_RATIO * 10) / 10);
  const fontSize = (value: unknown): number => {
    const configured = Math.max(1, Number(value) || 26);
    if (scale >= 1) return Math.max(PLAYER_FONT_MIN_PX, configured);
    return Math.max(PLAYER_FONT_MIN_PX, Math.min(configured, cap));
  };
  const px = (value: unknown): string => `${Math.round((Number(value) || 0) * scale * 10) / 10}px`;
  return {
    primaryFontSize: `${fontSize(appearance.primaryFontSize)}px`,
    secondaryFontSize: `${fontSize(appearance.secondaryFontSize)}px`,
    primaryStrokeWidth: px(appearance.primaryStrokeWidth),
    secondaryStrokeWidth: px(appearance.secondaryStrokeWidth),
    lineGap: Math.round(SUBTITLE_LINE_GAP * scale * 10) / 10,
    paddingTop: px(3),
    paddingInline: px(10),
    paddingBottom: px(5),
    radius: px(4),
  };
}

/**
 * 两行盒高与自然行距换算成中心距百分比：中心距 = (上行盒高 + 下行盒高) / 2 + 行距。
 * 返回值供 constrainCenter 使用；盒高或画面高缺失时返回 0，由调用方退回兜底间隔。
 */
export function minCenterGapPercent(
  heights: Record<Role, number>,
  areaHeight: number,
  lineGap: number,
): number {
  if (!(areaHeight > 0)) return 0;
  const total = Math.max(0, Number(heights.primary) || 0) + Math.max(0, Number(heights.secondary) || 0);
  const gap = Math.max(0, Number(lineGap) || 0);
  return ((total / 2 + gap) / areaHeight) * 100;
}

export function layoutSubtitleBoxes(
  centers: SubtitleCenters,
  heights: Record<Role, number>,
  areaHeight: number,
  lineGap: number,
): SubtitleBox[] {
  const boxes: SubtitleBox[] = [];
  for (const role of ROLES) {
    const height = heights[role];
    const rect = height > 0 && areaHeight > 0 ? rectFromCenter(centers[role], areaHeight, height) : null;
    if (rect) boxes.push({ role, top: Math.round(rect.top * 100) / 100, height, clipped: false });
  }
  if (boxes.length === 2) {
    const first = boxes[0]!;
    const second = boxes[1]!;
    const upper = first.top <= second.top ? first : second;
    const lower = first.top <= second.top ? second : first;
    if (upper.top + upper.height > lower.top) {
      const gap = Math.min(lineGap, areaHeight);
      fitBoxHeights(centers, upper, lower, areaHeight, gap);
      separateBoxes(upper, lower, areaHeight, gap);
    }
  } else if (boxes.length === 1 && boxes[0]!.height > areaHeight) {
    const box = boxes[0]!;
    box.height = areaHeight;
    box.top = 0;
    box.clipped = true;
  }
  return boxes;
}

function fitBoxHeights(
  centers: SubtitleCenters,
  upper: SubtitleBox,
  lower: SubtitleBox,
  areaHeight: number,
  gap: number,
): void {
  const available = areaHeight - gap;
  if (upper.height + lower.height <= available) return;
  // 容量不足先均分；短盒剩余份额交给长盒，不改变字号。
  const upperHeight = Math.floor(Math.min(upper.height, Math.max(available / 2, available - lower.height)) * 100) / 100;
  lower.height = Math.min(lower.height, available - upperHeight);
  upper.height = upperHeight;
  for (const box of [upper, lower]) {
    box.clipped = true;
    box.top = Math.round(rectFromCenter(centers[box.role], areaHeight, box.height)!.top * 100) / 100;
  }
}

function separateBoxes(upper: SubtitleBox, lower: SubtitleBox, areaHeight: number, gap: number): void {
  // 百分之一像素整数计算，避免舍入缩小恰好满足的间隙。
  let upperTop = Math.round(upper.top * 100);
  let lowerTop = Math.round(lower.top * 100);
  const upperHeight = Math.round(upper.height * 100);
  const lowerHeight = Math.round(lower.height * 100);
  const area = Math.round(areaHeight * 100);
  let missing = Math.max(0, upperTop + upperHeight + Math.round(gap * 100) - lowerTop);
  const upperDistance = Math.min(upperTop, area - upperTop - upperHeight);
  const lowerDistance = Math.min(lowerTop, area - lowerTop - lowerHeight);
  if (upperDistance >= lowerDistance) {
    const shift = Math.min(missing, upperTop);
    upperTop -= shift;
    missing -= shift;
    lowerTop += Math.min(missing, area - lowerTop - lowerHeight);
  } else {
    const shift = Math.min(missing, area - lowerTop - lowerHeight);
    lowerTop += shift;
    missing -= shift;
    upperTop -= Math.min(missing, upperTop);
  }
  upper.top = upperTop / 100;
  lower.top = lowerTop / 100;
}
