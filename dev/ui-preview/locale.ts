import { createTranslator } from "../../extension/src/i18n";
import enBundle from "../../extension/locales/en.json";
import contentEnglish from "../../extension/locales/content/en.json";
import { buildPseudoBundle } from "./pseudoLocale";
import { language } from "./fixtures";

export const localeUrls = import.meta.glob<string>("../../extension/locales/*.json", {
  query: "?url",
  import: "default",
  eager: true,
});

export function resolvePreviewLocaleUrl(path: string): string {
  const match = /locales\/([\w-]+)\.json$/.exec(path);
  const id = match?.[1] ?? "en";
  return localeUrls[`../../extension/locales/${id}.json`] ?? localeUrls["../../extension/locales/en.json"]!;
}

const contentLocaleUrls = import.meta.glob<string>("../../extension/locales/content/*.json", {
  query: "?url",
  import: "default",
  eager: true,
});

export const pseudoBundle = Object.freeze(buildPseudoBundle(enBundle));

export const previewTranslator = createTranslator();
export const localeReady = previewTranslator.initialize(
  { runtime: { getURL: resolvePreviewLocaleUrl } },
  {
    preference: language === "pseudo" ? "en" : language,
    resources: async (locale) => {
      if (language === "pseudo") return { ...pseudoBundle };
      const url = resolvePreviewLocaleUrl(`locales/${locale}.json`);
      const res = await fetch(url);
      if (!res.ok) return null;
      return (await res.json()) as Record<string, string>;
    },
  },
);

/**
 * 播放页模块（提示、快捷面板、原生菜单）在生产里只拿得到 locales/content 子集和同一份子集的英文兜底。
 * 预览按同样的来源初始化，子集漏了条目时这里会和真实播放页一样露出键名。
 */
export function initializeContentTranslator(translator: ReturnType<typeof createTranslator>): Promise<void> {
  translator.setFallback(contentEnglish);
  return translator.initialize(
    { runtime: { getURL: resolvePreviewLocaleUrl } },
    {
      preference: language === "pseudo" ? "en" : language,
      resources: async (locale) => {
        if (language === "pseudo") return buildPseudoBundle(contentEnglish);
        const url = contentLocaleUrls[`../../extension/locales/content/${locale}.json`];
        if (!url) return null;
        const res = await fetch(url);
        return res.ok ? (await res.json()) as Record<string, string> : null;
      },
    },
  );
}
