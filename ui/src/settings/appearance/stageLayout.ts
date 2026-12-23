import { clampCenter } from "../../../../extension/src/appearanceEdit";
import type { Role } from "../../../../extension/src/settingsTypes";
import { layoutSubtitleBoxes, minCenterGapPercent, playerAppearance, type SubtitleFrame } from "../../../../extension/src/subtitleGeometry";
import type { SettingsState } from "../../lib/storage";
import { POSITION_RANGE } from "./constants";

export const REFERENCE_FRAME: Readonly<SubtitleFrame> = { width: 1280, height: 720 };
/** 720px 参考帧上下安全余量：为选中环、宽度带与角手柄预留清晰呼吸空间，避免多行字幕贴边裁切。 */
export const STAGE_SAFE_MARGIN_PX = 28;
export interface BoxRect { top: number; height: number; clipped: boolean }
export interface CenterBounds { min: number; max: number }
export interface StageLayoutResult {
  width: number;
  height: number;
  aspectRatio: string;
  rects: Record<Role, BoxRect>;
  /** 按实测盒高与安全余量推导出的各行合法 CenterY 范围。 */
  centerBounds: Record<Role, CenterBounds>;
  /** 当前自然盒高与参考帧行距换算出的最小中心距百分比，供位置约束使用。 */
  minCenterGap: number;
}
export interface StageLayoutInput {
  settings: SettingsState;
  heights: Record<Role, number>;
  frame?: SubtitleFrame;
  draft?: { role: Role; y: number } | null;
}

export function computeCenterBounds(
  heights: Record<Role, number>,
  frameHeight: number,
): Record<Role, CenterBounds> {
  const fallback: CenterBounds = { min: POSITION_RANGE.min, max: POSITION_RANGE.max };
  if (!(frameHeight > 0)) return { primary: fallback, secondary: fallback };
  const marginPx = Math.round(frameHeight * (STAGE_SAFE_MARGIN_PX / REFERENCE_FRAME.height));
  const forRole = (role: Role): CenterBounds => {
    const height = heights[role];
    if (!(height > 0)) return fallback;
    const usableMargin = height + marginPx * 2 < frameHeight ? marginPx : 0;
    const half = height / 2 + usableMargin;
    const min = clampCenter(Math.max(POSITION_RANGE.min, (half / frameHeight) * 100));
    const max = clampCenter(Math.min(POSITION_RANGE.max, ((frameHeight - half) / frameHeight) * 100));
    return min <= max ? { min, max } : fallback;
  };
  return { primary: forRole("primary"), secondary: forRole("secondary") };
}

export function frameAspectRatio(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(Math.round(width), Math.round(height));
  return divisor > 0 ? `${Math.round(width) / divisor} / ${Math.round(height) / divisor}` : `${width} / ${height}`;
}

export function layoutStage({
  settings,
  heights,
  frame = REFERENCE_FRAME,
  draft = null,
}: StageLayoutInput): StageLayoutResult {
  const centerBounds = computeCenterBounds(heights, frame.height);
  const clampToRole = (role: Role, value: number): number =>
    Math.min(centerBounds[role].max, Math.max(centerBounds[role].min, value));
  const centers = {
    primary: settings.primaryCenterY,
    secondary: settings.secondaryCenterY,
  };
  if (draft) centers[draft.role] = clampToRole(draft.role, draft.y);
  const metrics = playerAppearance(frame, settings);
  const boxes = layoutSubtitleBoxes(centers, heights, frame.height, metrics.lineGap);
  const rects: Record<Role, BoxRect> = {
    primary: { top: 0, height: 0, clipped: false },
    secondary: { top: 0, height: 0, clipped: false },
  };
  for (const box of boxes) rects[box.role] = box;
  return {
    width: frame.width,
    height: frame.height,
    aspectRatio: frameAspectRatio(frame.width, frame.height),
    rects,
    centerBounds,
    minCenterGap: minCenterGapPercent(heights, frame.height, metrics.lineGap),
  };
}
