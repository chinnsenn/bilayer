/**
 * [INPUT]: 依赖站点注册表、持久设置与字幕模式类型。
 * [OUTPUT]: 提供默认值、站点偏好补缺、风格指令解析、语言规范化与安全投影。
 * [POS]: 后台、播放与设置页共用的默认设置入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { GLOSSARY_DEFAULT_SOURCES } from "./glossary";
import { getSite, staticSiteIds } from "./siteRegistry";
import { STYLE_SUFFIXES, type StoredSettings, type ContentSettings, type TargetLanguage, type AiTargetLanguage, type SecondSubtitle } from "./settingsTypes";

const LEGACY_TRANSLATION_PROMPT_ZH = "你是一位专业的影视字幕翻译员，也是目标语言的母语使用者。保留人名、专有名词和既有译名；结合上下文处理代词、时态、人物关系和语气。使用自然、简洁、适合屏幕阅读的字幕表达，不添加解释、注释或额外说明。";
export const DEFAULT_TRANSLATION_PROMPT = "You are a professional film and TV subtitle translator and a native speaker of the target language. Preserve personal names, proper nouns, and established translations; use context to resolve pronouns, tenses, relationships, and tone. Use natural, concise subtitle wording suited for on-screen reading, without adding explanations, notes, or extra commentary.";

/** 只保留自定义指令。空值和历史内置文本均跟随默认。 */
export function normalizeStoredStyleGuide(value: unknown): string {
  const guide = typeof value === "string" ? value.trim() : "";
  return guide === LEGACY_TRANSLATION_PROMPT_ZH || guide === DEFAULT_TRANSLATION_PROMPT ? "" : guide;
}

/** 显示、请求和缓存共用同一指令，不随界面语言切换。 */
export function resolveTranslationStyleGuide(value: unknown): string {
  return normalizeStoredStyleGuide(value) || DEFAULT_TRANSLATION_PROMPT;
}
export const TARGET_LANGUAGE_CODES = Object.freeze([
  "zh-Hans", "zh-Hant", "ja", "ko", "en", "es", "fr", "de", "it", "pt-BR", "ru", "ar", "hi",
] as const satisfies readonly TargetLanguage[]);
export const CACHE_DEFAULTS = Object.freeze({ aiCacheMode: "session" as const, aiCacheRetentionDays: 30, aiCacheMaxMiB: 256 });
export const CACHE_RANGES = Object.freeze({ aiCacheRetentionDays: 3650, aiCacheMaxMiB: 65536 });
export const NUMBER_RANGES = Object.freeze({ aiContextCount: 4, aiStyleGuideBytes: 2000 });
export const STYLE_ROLE_SUFFIXES = Object.freeze(STYLE_SUFFIXES);
export const DEFAULT_MODEL_PARAMETERS = Object.freeze({ temperature: 0.2, top_p: null, max_tokens: null });
export const DEFAULT_GUIDANCE = Object.freeze({
  entrySeen: false, settingsSeen: false, panelSeen: false,
  aiPromptCount: 0 as const, aiPromptDismissed: false, aiCostAcknowledged: false,
});

/** 使用语言标签而非界面偏好；脚本与地区均明确时，以显式脚本优先。 */
export function canonicalizeMyLanguage(browserLanguage: string): TargetLanguage {
  const parts = browserLanguage.toLowerCase().split("-");
  const language = parts[0];
  if (language === "zh") {
    if (parts.includes("hant")) return "zh-Hant";
    if (parts.includes("hans")) return "zh-Hans";
    return parts.some((part) => ["tw", "hk", "mo"].includes(part)) ? "zh-Hant" : "zh-Hans";
  }
  if (language === "pt") return "pt-BR";
  return TARGET_LANGUAGE_CODES.find((code) => code === language) ?? "en";
}

/** 为当前读取 / 首装生成独立嵌套值，避免会话与草稿修改污染默认种子。 */
export function createDefaultSettings(browserLanguage: string): StoredSettings {
  return {
    enabled: true,
    myLanguage: canonicalizeMyLanguage(browserLanguage),
    aiTargetLanguage: "inherit",
    aiSource: { kind: "first" }, secondSubtitle: { kind: "auto" },
    firstSubtitleOnTop: true, translationOnly: false,
    aiJapaneseRuby: false, sites: Object.fromEntries(staticSiteIds().map((id) => [id, true])), advancedDiagnostics: false,
    aiProviderId: "",
    providers: [],
    aiContextCount: 2, aiStyleGuide: "", aiGlossaryEnabled: false, aiWaitForFirstSubtitle: true,
    aiGlossaryInferenceEnabled: false,
    aiGlossaryPlotEnabled: false,
    aiGlossarySources: [...GLOSSARY_DEFAULT_SOURCES],
    ...CACHE_DEFAULTS,
    primaryFontSize: 24, secondaryFontSize: 28, primaryCenterY: 67, secondaryCenterY: 79,
    primaryFontFamily: "system", secondaryFontFamily: "system", primaryFontWeight: 700, secondaryFontWeight: 700,
    primaryTextColor: "#FFFFFF", secondaryTextColor: "#E9C77A", primaryTextOpacity: 100, secondaryTextOpacity: 100,
    primaryStrokeWidth: 1, secondaryStrokeWidth: 1, primaryStrokeColor: "#09090B", secondaryStrokeColor: "#09090B",
    primaryBackgroundColor: "#081521", secondaryBackgroundColor: "#081521", primaryBackgroundOpacity: 65, secondaryBackgroundOpacity: 65,
    primaryLineHeight: 1.28, secondaryLineHeight: 1.28, primaryMaxWidth: 86, secondaryMaxWidth: 86,
    uiLanguage: "auto", onboardingCompleted: false, guidance: { ...DEFAULT_GUIDANCE },
  };
}

/** 递归冻结默认表的嵌套值：旧表是扁平标量，新默认值含 providers/sites/guidance 等对象，顶层冻结不足以守住不变量。 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  return Object.freeze(value);
}

/** 无浏览器语言的静态使用点采用确定性的 en；真正读存储须传实际浏览器界面语言。 */
export const DEFAULT_SETTINGS: Readonly<StoredSettings> = deepFreeze(createDefaultSettings("en"));
export const INSTALL_SEED = DEFAULT_SETTINGS;

/** 存储信任边界只接受全局模式，移除额外字段；本片 track 不能成为持久默认。 */
export function normalizeSecondSubtitle(value: unknown): SecondSubtitle {
  if (value && typeof value === "object" && !Array.isArray(value) && "kind" in value) {
    switch (value.kind) {
      case "auto": case "native": case "ai": case "off": return { kind: value.kind };
    }
  }
  return { kind: "auto" };
}

const AI_TARGET_LOCALE_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
/** AI 目标语言：缺省或非法回落 "inherit"，合法 BCP-47 保留原值。 */
export function normalizeAiTargetLanguage(value: unknown): AiTargetLanguage {
  if (typeof value !== "string") return "inherit";
  const trimmed = value.trim();
  if (!trimmed || trimmed === "inherit") return "inherit";
  return AI_TARGET_LOCALE_PATTERN.test(trimmed) ? trimmed : "inherit";
}

/** 内置站点缺键时沿用默认值，可选站点仅保留已记录的偏好。 */
export function normalizeSitePreferences(value: unknown): StoredSettings["sites"] {
  const sites = { ...DEFAULT_SETTINGS.sites };
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [id, enabled] of Object.entries(value)) {
      if (typeof enabled === "boolean" && getSite(id)?.active) sites[id] = enabled;
    }
  }
  return sites;
}

function projectDefaults<T extends ContentSettings>(defaults: T, stored: Record<string, unknown> | null | undefined): T {
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
    const current = stored?.[key];
    switch (key) {
      case "secondSubtitle": return [key, normalizeSecondSubtitle(current)];
      case "aiTargetLanguage": return [key, normalizeAiTargetLanguage(current)];
      case "sites": return [key, normalizeSitePreferences(current)];
      default: return [key, current === undefined ? value : current];
    }
  })) as T;
}

/** storage 边界补缺：仅投影新合同已知键；值校验由存储边界负责，不解释旧键。 */
export function withDefaults(stored: Record<string, unknown> | null | undefined, browserLanguage = "en"): StoredSettings {
  return projectDefaults(createDefaultSettings(browserLanguage), stored);
}

/** 先建立安全键集合，再读取输入值；从不访问 providers。 */
export function createContentSettings(stored: Record<string, unknown>, browserLanguage: string): ContentSettings {
  const { providers: _providers, ...defaults } = createDefaultSettings(browserLanguage);
  return projectDefaults(defaults, stored);
}
