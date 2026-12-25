import { createTranslator } from "../../extension/src/i18n";
import enBundle from "../../extension/locales/en.json";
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
