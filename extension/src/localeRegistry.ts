/**
 * [INPUT]: 依赖 ../locales/index.json 注册的语言元数据。
 * [OUTPUT]: 提供 LOCALE_ENTRIES、LOCALE_IDS、Locale、UiLanguage、availableLanguages 与语言解析/属性查询函数。
 * [POS]: 全部运行时与 UI 共享的语言注册表唯一入口，匹配浏览器语言与宿主原生文案语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import rawEntries from "../locales/index.json";

export type LocaleDirection = "ltr" | "rtl";
export type ManifestBrowser = "chrome" | "firefox" | "safari";

export interface LocaleEntry {
  readonly id: string;
  readonly bcp47: string;
  readonly autonym: string;
  readonly dir: LocaleDirection;
  readonly strict: boolean;
  readonly machineTranslated?: boolean;
  readonly manifestLocales?: Partial<Record<ManifestBrowser, string>>;
}

export type Locale = string;
export type UiLanguage = "auto" | Locale;

export const LOCALE_ENTRIES: readonly LocaleEntry[] = Object.freeze(
  (rawEntries as LocaleEntry[]).map((entry) => Object.freeze({ ...entry })),
);
export const LOCALE_IDS: readonly Locale[] = Object.freeze(LOCALE_ENTRIES.map((entry) => entry.id));
export const availableLanguages: readonly UiLanguage[] = Object.freeze(["auto", ...LOCALE_IDS]);

const ENTRY_BY_ID = new Map<string, LocaleEntry>(LOCALE_ENTRIES.map((entry) => [entry.id, entry]));

export function isRegisteredLocale(value: unknown, entries: readonly LocaleEntry[] = LOCALE_ENTRIES): value is Locale {
  if (typeof value !== "string") return false;
  if (entries === LOCALE_ENTRIES) return ENTRY_BY_ID.has(value);
  return entries.some((entry) => entry.id === value);
}

export function localeEntry(id: unknown, entries: readonly LocaleEntry[] = LOCALE_ENTRIES): LocaleEntry | undefined {
  if (typeof id !== "string") return undefined;
  if (entries === LOCALE_ENTRIES) return ENTRY_BY_ID.get(id);
  return entries.find((entry) => entry.id === id);
}

export function localeBcp47(id: unknown, entries: readonly LocaleEntry[] = LOCALE_ENTRIES): string {
  return localeEntry(id, entries)?.bcp47 ?? "en";
}

export function localeDir(id: unknown, entries: readonly LocaleEntry[] = LOCALE_ENTRIES): LocaleDirection {
  return localeEntry(id, entries)?.dir === "rtl" ? "rtl" : "ltr";
}

export function normalizePreference(value: unknown, entries: readonly LocaleEntry[] = LOCALE_ENTRIES): UiLanguage {
  const code = typeof value === "string" ? value.trim() : "";
  return isRegisteredLocale(code, entries) ? code : "auto";
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/_/g, "-").toLowerCase();
}

/** 按注册表匹配 BCP-47 标签；未命中任何已注册语言时返回 null，供宿主原生文案回落。 */
export function matchRegisteredLanguage(
  languageTag: string,
  entries: readonly LocaleEntry[] = LOCALE_ENTRIES,
): Locale | null {
  const normalized = normalizeTag(languageTag);
  if (!normalized) return null;

  for (const entry of entries) {
    if (normalizeTag(entry.id) === normalized || normalizeTag(entry.bcp47) === normalized) {
      return entry.id;
    }
  }

  const parts = normalized.split("-").filter(Boolean);
  const primary = parts[0];
  if (!primary) return null;

  if (primary === "zh") {
    const isTraditional = parts.includes("hant") || parts.some((part) => part === "tw" || part === "hk" || part === "mo");
    if (isTraditional) {
      if (isRegisteredLocale("zh_TW", entries)) return "zh_TW";
      if (isRegisteredLocale("zh_CN", entries)) return "zh_CN";
    } else if (isRegisteredLocale("zh_CN", entries)) {
      return "zh_CN";
    }
  }

  if (primary === "pt" && isRegisteredLocale("pt_BR", entries)) {
    return "pt_BR";
  }

  const primaryMatch = entries.find((entry) => normalizeTag(entry.bcp47).split("-")[0] === primary);
  return primaryMatch ? primaryMatch.id : null;
}

export function matchBrowserLocale(
  browserLanguage: string,
  entries: readonly LocaleEntry[] = LOCALE_ENTRIES,
): Locale {
  return matchRegisteredLanguage(browserLanguage, entries) ?? (isRegisteredLocale("en", entries) ? "en" : entries[0]?.id ?? "en");
}

export function resolveLocale(
  preference: unknown,
  browserLanguage: string,
  entries: readonly LocaleEntry[] = LOCALE_ENTRIES,
): Locale {
  const code = normalizePreference(preference, entries);
  if (code !== "auto") return code;
  return matchBrowserLocale(browserLanguage, entries);
}

/** 注入宿主原生 UI 的文案语言合同：宿主文档语言命中已注册 locale 时随宿主，否则回落扩展 UI 语言或 en。 */
export function resolveNativeCopyLocale(
  hostLanguage: unknown,
  uiLocale: unknown,
  entries: readonly LocaleEntry[] = LOCALE_ENTRIES,
): Locale {
  const host = typeof hostLanguage === "string" ? hostLanguage : "";
  const matched = matchRegisteredLanguage(host, entries);
  if (matched) return matched;
  if (isRegisteredLocale(uiLocale, entries)) return uiLocale;
  return isRegisteredLocale("en", entries) ? "en" : entries[0]?.id ?? "en";
}
