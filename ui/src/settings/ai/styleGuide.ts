/**
 * [INPUT]: 依赖共享风格指令规范化与设置字节限制。
 * [OUTPUT]: 提供编辑器字节校验与风格指令存储值。
 * [POS]: 设置页风格指令编辑与持久设置之间的边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import {
  normalizeStoredStyleGuide, NUMBER_RANGES,
} from "../../../../extension/src/settingsDefaults";

export const STYLE_GUIDE_MAX = NUMBER_RANGES.aiStyleGuideBytes;

export function isFollowingDefault(stored: string): boolean {
  return normalizeStoredStyleGuide(stored) === "";
}

/** 提交值：空白与内置默认全文归空串（继续跟随默认），超限返回 null，不截断 */
export function storedValueFor(input: string): string | null {
  const value = normalizeStoredStyleGuide(input);
  return styleBytes(value) <= STYLE_GUIDE_MAX ? value : null;
}

export function styleBytes(input: string): number {
  return new TextEncoder().encode(input).length;
}
