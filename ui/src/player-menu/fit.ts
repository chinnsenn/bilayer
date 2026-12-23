
/** std 标准 > compact 紧凑 > min 最小 > bar 条；tiny 仅在条档也放不下时出现，只剩设置入口。 */
export type Density = "std" | "compact" | "min" | "bar" | "tiny";
export const DENSITIES: readonly Density[] = ["std", "compact", "min", "bar"];

export interface Rect { left: number; top: number; right: number; bottom: number }

/** 面板顶边距、与控制栏锚点的间隙、底边距、左右边距（px，viewport 单位）。 */
export const TOP = 16;
export const GAP = 8;
export const BOTTOM = 16;
export const SIDE = 16;
/** 播放器不窄于此值时 compact/min 用两列 */
export const WIDE_PLAYER = 640;
/** 播放器窄于此值时条档开关只留滑块 */
export const NARROW_PLAYER = 360;
/** 播放器矮于此值时连条档都放不下，直接退到 tiny */
export const MIN_BAR_PLAYER_HEIGHT = 60;
/** 矮于此值的播放器只用最小档：只留两行字幕与头部齿轮。 */
export const SHORT_PLAYER = 360;

export function viewportFlags(playerWidth: number): { wide: boolean; narrow: boolean } {
  return { wide: playerWidth >= WIDE_PLAYER, narrow: playerWidth < NARROW_PLAYER };
}

/** 面板底边固定在控制栏锚点上沿上方 GAP。 */
export function bottomLineOf(anchor: Rect): number {
  return anchor.top - GAP;
}

/**
 * 可用高度：从播放器顶部（扣 TOP）到面板底线 bottomLine（bottomLineOf 的结果）
 * clear  = 控制栏锚点上方的可用高度
 * inside = 仍在播放器内的可用高度
 */
export function availableHeights(bounds: Rect, bottomLine: number): { clear: number; inside: number } {
  const inside = bounds.bottom - bounds.top - TOP - BOTTOM;
  const clear = Math.min(inside, bottomLine - (bounds.top + TOP));
  return { clear, inside };
}

/**
 * 逐档渲染并实测（measure 返回该档自然高度）：
 * 取 std/compact/min/bar 中第一个 <= clear 的档；都放不下就退到 tiny。
 * 矮于 SHORT_PLAYER 的播放器只从 min → bar → tiny 里选，只留两行字幕与头部齿轮。
 * 不为容纳面板移动锚点底线。播放器本身矮于 60px 时不测量直接 tiny。
 */
export async function pickDensity(
  measure: (density: Density) => number | Promise<number>,
  limits: { clear: number; inside: number; playerHeight: number },
): Promise<Density> {
  if (limits.playerHeight < MIN_BAR_PLAYER_HEIGHT) return "tiny";
  const order: readonly Density[] =
    limits.playerHeight < SHORT_PLAYER ? ["min", "bar"] : DENSITIES;
  for (const density of order) {
    const height = await measure(density);
    if (height <= limits.clear) return density;
  }
  return "tiny";
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

/**
 * 面板以锚点中心对齐；宽度仅够放下面板时，左右边距等量缩小。
 * 纵向保持锚线。控制器选档并验证实测面板是否在播放器内。
 */
export function placePanel(
  anchor: Rect, bounds: Rect, panel: { width: number; height: number },
): { left: number; top: number } {
  const side = clamp((bounds.right - bounds.left - panel.width) / 2, 0, SIDE);
  const left = clamp((anchor.left + anchor.right - panel.width) / 2, bounds.left + side, bounds.right - panel.width - side);
  const top = bottomLineOf(anchor) - panel.height;
  return { left, top };
}
