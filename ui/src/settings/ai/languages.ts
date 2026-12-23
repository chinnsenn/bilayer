import { TARGET_LANGUAGE_CODES } from "../../../../extension/src/settingsDefaults";

export const LANGUAGE_LABEL_KEYS: Readonly<Record<string, string>> = {
  "zh-Hans": "langZhHans", "zh-Hant": "langZhHant", ja: "langJa", ko: "langKo", en: "langEn",
  es: "langEs", fr: "langFr", de: "langDe", it: "langIt", "pt-BR": "langPtBr", ru: "langRu", ar: "langAr", hi: "langHi",
};

export const targetLanguages = (): string[] => [...TARGET_LANGUAGE_CODES];

export const languageLabelKey = (code: string): string | undefined => LANGUAGE_LABEL_KEYS[code];
