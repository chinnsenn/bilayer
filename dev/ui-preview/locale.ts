import { createTranslator } from "../../extension/src/i18n";
import en from "../../extension/locales/en.json?url";
import zh from "../../extension/locales/zh_CN.json?url";
import { language } from "./fixtures";
export const previewTranslator = createTranslator();
export const localeReady = previewTranslator.initialize({ runtime: { getURL: (path) => path === "locales/zh_CN.json" ? zh : en } }, { preference: language });
