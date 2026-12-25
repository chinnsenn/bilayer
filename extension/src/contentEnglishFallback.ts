import contentEnglishSource from "../locales/content/en.json?raw";

/** content script 专用英文子集兜底：只含播放覆盖层、菜单与内容提示文案，避免打入完整设置页语言包。 */
export const contentEnglishFallback: Readonly<Record<string, string>> = Object.freeze(
  JSON.parse(contentEnglishSource) as Record<string, string>,
);
