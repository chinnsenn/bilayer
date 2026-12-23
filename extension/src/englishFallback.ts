import englishSource from "../locales/en.json?raw";

/** 只解析一次：所有注入方共享同一份冻结的英文文案。 */
export const englishFallback: Readonly<Record<string, string>> = Object.freeze(
  JSON.parse(englishSource) as Record<string, string>,
);
