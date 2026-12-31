// [INPUT]: 依赖扩展语言注册表与官网文案语言。
// [OUTPUT]: 提供语言菜单选项、首次访问语言判断与旧选择迁移。
// [POS]: 官网语言选择的唯一入口，匹配规则与扩展共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { LOCALE_ENTRIES, matchRegisteredLanguage, type LocaleEntry } from "../../../extension/src/localeRegistry";
import { COPY, type Locale } from "../content/copy";

export type LocaleOption = LocaleEntry & { readonly id: Locale };

function isSiteLocale(value: unknown): value is Locale {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(COPY, value);
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = LOCALE_ENTRIES.filter(
  (entry): entry is LocaleOption => isSiteLocale(entry.id),
);

export function localeOption(locale: Locale): LocaleOption {
  return LOCALE_OPTIONS.find((option) => option.id === locale)!;
}

function matchLanguages(languages: readonly string[]): Locale | null {
  for (const language of languages) {
    const matched = matchRegisteredLanguage(language);
    if (isSiteLocale(matched)) return matched;
  }
  return null;
}

/** 访客自己选过的语言优先，其次按浏览器语言顺序匹配，都没有时用英文。 */
export function resolveSiteLocale(saved: string | null, languages: readonly string[]): Locale {
  if (isSiteLocale(saved)) return saved;
  // 旧版只有一种中文，存的是 "zh"。按浏览器里的中文区分简繁。
  if (saved === "zh") {
    return matchLanguages(languages.filter((language) => /^zh\b/i.test(language))) ?? "zh_CN";
  }
  return matchLanguages(languages) ?? "en";
}
