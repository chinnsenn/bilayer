export type SubtitleRole = "primary" | "secondary";

export interface ContextLineRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** overlay 命中输入：role、当前 cue 原始 text（不含 ruby 读音）、行盒与不透明请求关联。 */
export interface ContextHitLine {
  role: SubtitleRole;
  text: string;
  rect: ContextLineRect;
  request?: unknown;
}

export interface ContextHit {
  role: SubtitleRole;
  text: string;
  request?: unknown;
}

/** 菜单项身份：第一行、第二行、两行连接或本句请求。 */
export type ContextMenuEntryId = "primary" | "secondary" | "both" | "request";

export type ContextMenuRequestOutcome = "opened" | "unavailable" | "stale" | "failed";

export interface ContextMenuEntry {
  id: ContextMenuEntryId;
  text: string;
  disabled: boolean;
}

export interface ContextMenuSize {
  width: number;
  height: number;
}

export interface ContextMenuBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function hasText(text: string): boolean {
  return text.trim().length > 0;
}

/** 按行盒命中；空行与行外都返回 null，重叠时保持调用方顺序（primary 优先）。 */
export function hitTestSubtitleLines(
  clientX: number,
  clientY: number,
  lines: readonly ContextHitLine[],
): ContextHit | null {
  for (const line of lines) {
    if (!hasText(line.text)) continue;
    const { left, top, width, height } = line.rect;
    if (clientX >= left && clientX <= left + width && clientY >= top && clientY <= top + height) {
      return { role: line.role, text: line.text, ...(line.request === undefined ? {} : { request: line.request }) };
    }
  }
  return null;
}

/** 非空行按显示顺序用单个换行连接；两行都空时返回空串。 */
export function joinSubtitleLines(primary: string, secondary: string): string {
  return [primary, secondary].filter(hasText).join("\n");
}

/** 四项动作：三项复制 + 本句请求；请求项始终可点，缺失时由宿主给出明确提示。 */
export function buildContextMenuEntries(primary: string, secondary: string): ContextMenuEntry[] {
  const both = joinSubtitleLines(primary, secondary);
  return [
    { id: "primary", text: primary, disabled: !hasText(primary) },
    { id: "secondary", text: secondary, disabled: !hasText(secondary) },
    { id: "both", text: both, disabled: !hasText(both) },
    { id: "request", text: "", disabled: false },
  ];
}

/** 指针落点夹取到播放器可视区内；菜单比区域更大时贴左 / 上边。 */
export function clampContextMenuPosition(
  pointer: { x: number; y: number },
  menu: ContextMenuSize,
  bounds: ContextMenuBounds,
  margin = 0,
): { x: number; y: number } {
  const minX = bounds.left + margin;
  const minY = bounds.top + margin;
  const maxX = bounds.left + bounds.width - menu.width - margin;
  const maxY = bounds.top + bounds.height - menu.height - margin;
  return {
    x: Math.min(Math.max(pointer.x, minX), Math.max(minX, maxX)),
    y: Math.min(Math.max(pointer.y, minY), Math.max(minY, maxY)),
  };
}
