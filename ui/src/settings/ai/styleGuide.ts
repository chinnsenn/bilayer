import {
  DEFAULT_TRANSLATION_PROMPT, DEFAULT_TRANSLATION_PROMPT_EN, defaultTranslationPrompt, NUMBER_RANGES,
} from "../../../../extension/src/settingsDefaults";

export const STYLE_GUIDE_MAX = NUMBER_RANGES.aiStyleGuideBytes;

export function isFollowingDefault(stored: string): boolean {
  return stored.trim() === "";
}

/** 编辑框显示值：跟随默认时显示当前界面语言的默认文本，用户能直接看到并修改它 */
export function editorText(stored: string, language?: string): string {
  return isFollowingDefault(stored) ? defaultTranslationPrompt(language) : stored;
}

/** 提交值：空白与内置默认全文归空串（继续跟随默认），超限返回 null，不截断 */
export function storedValueFor(input: string): string | null {
  const value = input.trim();
  // 两种内置默认文本都归空串：与后台 customStyleGuide 的判定保持同一口径
  if (value === "" || value === DEFAULT_TRANSLATION_PROMPT.trim() || value === DEFAULT_TRANSLATION_PROMPT_EN.trim()) return "";
  return styleBytes(value) <= STYLE_GUIDE_MAX ? value : null;
}

export function styleBytes(input: string): number {
  return new TextEncoder().encode(input).length;
}
